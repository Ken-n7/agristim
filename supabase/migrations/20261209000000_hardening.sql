-- Hardening: auto batch numbers, feeds sold by sack or kg, stricter input checks, closed write holes.

-- 1. Fractional stock: an opened 50 kg sack sold 2.5 kg at a time leaves 0.95 sack. 4 decimals keeps 0.01 kg exact on a 50 kg sack.
alter table public.batches alter column qty_received type numeric(12,4), alter column qty_remaining type numeric(12,4);
alter table public.sale_batches alter column qty type numeric(12,4);
alter table public.losses alter column qty type numeric(12,4);
alter table public.sale_items alter column qty type numeric(12,4);

-- 2. Products sold by kg: how many kg one stock unit (sack) holds and the per-kg price. Both or neither.
alter table public.products
  add column kg_per_unit numeric(8,3) check (kg_per_unit > 0),
  add column kilo_price numeric(10,2) check (kilo_price >= 0),
  add constraint kilo_pricing_complete check ((kg_per_unit is null) = (kilo_price is null));

-- Sale lines keep the quantity and prices in the unit sold ('unit' = the product's own unit, or 'kg');
-- base_qty is what came off the shelf, in the product's unit.
alter table public.sale_items
  add column sold_by text not null default 'unit' check (sold_by in ('unit','kg')),
  add column base_qty numeric(12,4);
update public.sale_items set base_qty = qty;
alter table public.sale_items alter column base_qty set not null, add constraint base_qty_positive check (base_qty > 0);

-- 3. Batch numbers are generated, never typed: <3 letters of product>-<YYMMDD Manila>-<batch id>, e.g. CHI-261209-00042.
create or replace function private.batch_no(p_product_id integer, p_id integer) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(upper(left(regexp_replace(name, '[^A-Za-z0-9]', '', 'g'), 3)), ''), 'BAT')
      || '-' || to_char(private.today(), 'YYMMDD') || '-' || lpad(p_id::text, greatest(5, length(p_id::text)), '0')
  from public.products where id = p_product_id
$$;
create unique index batches_generated_no_unique on public.batches(batch_no) where batch_no ~ '^[A-Z0-9]{1,3}-[0-9]{6}-[0-9]{5,}$';

-- p_batch_no is ignored; the parameter stays so clients deployed before this migration keep working.
create or replace function public.stock_in(
  p_product_id integer, p_qty integer, p_batch_no text,
  p_supplier text default null, p_unit_id integer default null, p_expiry date default null
) returns integer language plpgsql security definer set search_path = '' as $$
declare v_id integer; v_no text;
begin
  if not private.is_active() then raise exception 'Not authorized'; end if;
  if p_qty is null or p_qty < 1 or p_qty > 1000000 then raise exception 'Enter a quantity from 1 to 1,000,000'; end if;
  if not exists(select 1 from public.products where id = p_product_id and not archived) then raise exception 'Product unavailable'; end if;
  if length(coalesce(p_supplier, '')) > 100 then raise exception 'Supplier name is too long'; end if;
  if p_expiry < private.today() then raise exception 'Expiry date is already past'; end if;
  if p_unit_id is not null and not exists(select 1 from public.storage_units where id = p_unit_id) then raise exception 'Storage unit not found'; end if;
  v_id := nextval(pg_get_serial_sequence('public.batches','id'));
  v_no := private.batch_no(p_product_id, v_id);
  insert into public.batches(id,product_id,batch_no,supplier,unit_id,qty_received,qty_remaining,expiry)
  values(v_id,p_product_id,v_no,nullif(trim(p_supplier),''),p_unit_id,p_qty,p_qty,p_expiry);
  insert into public.audit_log(user_id,action) values(auth.uid(),'stock-in batch ' || v_no || ' qty ' || p_qty);
  return v_id;
end;
$$;

-- Losses may be fractional (part of an opened sack).
drop function public.stock_out(integer,integer,text);
create function public.stock_out(p_batch_id integer, p_qty numeric, p_reason text)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_batch public.batches%rowtype; v_cost numeric(10,2); v_id integer;
begin
  if not private.is_active() then raise exception 'Not authorized'; end if;
  if p_qty is null or p_qty <= 0 or p_qty <> round(p_qty, 4) then raise exception 'Enter a valid loss quantity'; end if;
  if p_reason is null or p_reason not in ('expired','damaged','spoiled') then raise exception 'Choose a loss reason'; end if;
  select * into v_batch from public.batches where id = p_batch_id for update;
  if not found then raise exception 'Batch not found'; end if;
  if p_qty > v_batch.qty_remaining then raise exception 'Only % left in batch %', trim_scale(v_batch.qty_remaining), v_batch.batch_no; end if;
  select cost_price into v_cost from public.products where id = v_batch.product_id;
  update public.batches set qty_remaining = qty_remaining - p_qty where id = p_batch_id;
  insert into public.losses(product_id,qty,reason,amount)
  values(v_batch.product_id,p_qty,p_reason,round(p_qty * v_cost, 2)) returning id into v_id;
  insert into public.audit_log(user_id,action) values(auth.uid(),'stock-out batch ' || v_batch.batch_no || ' qty ' || trim_scale(p_qty));
  return v_id;
end;
$$;
revoke all on function public.stock_out(integer,numeric,text) from public;
grant execute on function public.stock_out(integer,numeric,text) to authenticated;

drop function private.free_stock(integer);
create function private.free_stock(p_product_id integer) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(qty_remaining) from public.batches
                   where product_id = p_product_id and qty_remaining > 0
                     and (expiry is null or expiry >= private.today())), 0)
       - coalesce((select sum(i.qty) from public.bulk_order_items i
                   join public.bulk_orders o on o.order_id = i.order_id
                   where i.product_id = p_product_id
                     and o.order_status not in ('Completed','Cancelled')), 0)
$$;

-- Lines: [{product_id, qty, sold_by?: 'unit'|'kg'}]. Units must be whole; kg needs the product's kg pricing.
create or replace function public.record_sale(p_type text, p_customer text, p_items jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_sale_id integer; v_product public.products%rowtype; v_batch public.batches%rowtype; v_item record;
  v_base numeric; v_remaining numeric; v_take numeric; v_price numeric(10,2); v_cost numeric(10,2); v_total numeric(12,2) := 0;
begin
  if not private.is_active() then raise exception 'Not authorized'; end if;
  if p_type is null or p_type not in ('retail','bulk') or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 100 then
    raise exception 'Invalid sale';
  end if;
  if length(coalesce(p_customer,'')) > 100 then raise exception 'Customer name too long'; end if;
  insert into public.sales(type,customer,total,user_id)
  values(p_type,nullif(trim(p_customer),''),0,auth.uid()) returning id into v_sale_id;
  for v_item in
    select product_id, coalesce(sold_by,'unit') as sold_by, sum(qty) as qty
    from jsonb_to_recordset(p_items) as x(product_id integer, qty numeric, sold_by text)
    group by product_id, coalesce(sold_by,'unit') order by product_id, 2
  loop
    if v_item.product_id is null or v_item.qty is null or v_item.qty <= 0 or v_item.qty > 1000000 then raise exception 'Invalid quantity'; end if;
    if v_item.sold_by not in ('unit','kg') then raise exception 'Invalid sale unit'; end if;
    select * into v_product from public.products where id = v_item.product_id and not archived for update;
    if not found then raise exception 'Product unavailable'; end if;
    if v_item.sold_by = 'unit' then
      if v_item.qty <> trunc(v_item.qty) then raise exception '% is sold in whole %s (or by kg)', v_product.name, v_product.unit; end if;
      v_base := v_item.qty;
      v_price := case when p_type = 'bulk' and v_product.bulk_price > 0 then v_product.bulk_price else v_product.retail_price end;
      v_cost := v_product.cost_price;
    else
      if v_product.kg_per_unit is null then raise exception '% is not sold by kg', v_product.name; end if;
      if v_item.qty <> round(v_item.qty, 2) then raise exception 'Enter kg with at most 2 decimals'; end if;
      -- ponytail: 4-decimal sack fractions are exact for 25/50 kg sacks; odd sizes (e.g. 30 kg) drift <0.01 kg per line. Track kg-stock separately if that matters.
      v_base := round(v_item.qty / v_product.kg_per_unit, 4);
      v_price := v_product.kilo_price;
      v_cost := round(v_product.cost_price / v_product.kg_per_unit, 2);
    end if;
    if private.free_stock(v_item.product_id) < v_base then
      raise exception 'Not enough % in stock (some may be reserved for pickup orders)', v_product.name;
    end if;
    v_remaining := v_base;
    for v_batch in
      select * from public.batches
      where product_id = v_item.product_id and qty_remaining > 0 and (expiry is null or expiry >= private.today())
      order by expiry nulls last, id for update
    loop
      exit when v_remaining = 0;
      v_take := least(v_remaining,v_batch.qty_remaining);
      update public.batches set qty_remaining = qty_remaining - v_take where id = v_batch.id;
      insert into public.sale_batches(sale_id,batch_id,qty) values(v_sale_id,v_batch.id,v_take)
        on conflict (sale_id,batch_id) do update set qty = public.sale_batches.qty + excluded.qty;
      v_remaining := v_remaining - v_take;
    end loop;
    if v_remaining > 0 then raise exception 'Not enough % in stock', v_product.name; end if;
    insert into public.sale_items(sale_id,product_id,qty,sold_by,base_qty,unit_price,unit_cost)
    values(v_sale_id,v_item.product_id,v_item.qty,v_item.sold_by,v_base,v_price,v_cost);
    v_total := v_total + round(v_item.qty * v_price, 2);
  end loop;
  update public.sales set total = v_total where id = v_sale_id;
  insert into public.audit_log(user_id,action) values(auth.uid(),'sale #' || v_sale_id || ' ' || p_type);
  return v_sale_id;
end;
$$;

-- complete_bulk_order re-prices its sale lines by product; restrict that to whole-unit lines (orders are always by unit).
create or replace function public.complete_bulk_order(p_order_id integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_order public.bulk_orders%rowtype; v_sale_id integer;
begin
  if not private.is_active() then raise exception 'Not authorized'; end if;
  select * into v_order from public.bulk_orders where order_id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.order_status in ('Completed','Cancelled') then raise exception 'Order is already %', lower(v_order.order_status); end if;
  perform set_config('app.completing_order', 'on', true);
  update public.bulk_orders set order_status = 'Completed' where order_id = p_order_id;
  if exists(select 1 from public.bulk_order_items where order_id = p_order_id) then
    v_sale_id := public.record_sale('bulk', left(v_order.customer_name,100),
      (select jsonb_agg(jsonb_build_object('product_id',product_id,'qty',qty)) from public.bulk_order_items where order_id = p_order_id));
    update public.sale_items si set unit_price = i.unit_price
    from public.bulk_order_items i where si.sale_id = v_sale_id and si.sold_by = 'unit' and i.order_id = p_order_id and i.product_id = si.product_id;
    update public.sales set total = (select sum(round(qty * unit_price, 2)) from public.sale_items where sale_id = v_sale_id) where id = v_sale_id;
    update public.bulk_orders set sale_id = v_sale_id where order_id = p_order_id;
  end if;
  perform set_config('app.completing_order', 'off', true);
  insert into public.audit_log(user_id,action) values(auth.uid(),'completed bulk order #' || p_order_id);
  return v_sale_id;
end;
$$;

create or replace function public.create_bulk_order(
  p_customer_name text, p_contact_number text, p_pickup_date date,
  p_pickup_time time, p_items jsonb, p_notes text
) returns integer language plpgsql security definer set search_path = '' as $$
declare v_id integer; v_item record; v_product public.products%rowtype; v_price numeric(10,2); v_total numeric(12,2) := 0;
begin
  if not private.is_active() then raise exception 'Not authorized'; end if;
  if length(trim(coalesce(p_customer_name,''))) not between 1 and 150 then raise exception 'Enter the customer name (up to 150 characters)'; end if;
  if nullif(trim(p_contact_number),'') !~ '^[0-9+() -]{7,30}$' then raise exception 'Enter a valid contact number (digits, spaces, + - ( ))'; end if;
  if p_pickup_date < private.today() then raise exception 'Pickup date can''t be in the past'; end if;
  if length(coalesce(p_notes,'')) > 1000 then raise exception 'Notes are too long (1,000 characters max)'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 100 then raise exception 'Add at least one product'; end if;
  v_id := nextval(pg_get_serial_sequence('public.bulk_orders','order_id'));
  insert into public.bulk_orders(order_id,order_number,customer_name,contact_number,pickup_date,pickup_time,total_amount,notes)
  values(v_id,'BO-' || to_char(now() at time zone 'Asia/Manila','YYYYMMDD') || '-' || lpad(v_id::text,6,'0'),
         trim(p_customer_name),nullif(trim(p_contact_number),''),p_pickup_date,p_pickup_time,0,nullif(trim(p_notes),''));
  for v_item in
    select product_id, sum(qty)::integer as qty
    from jsonb_to_recordset(p_items) as x(product_id integer, qty integer)
    group by product_id order by product_id
  loop
    if v_item.product_id is null or v_item.qty is null or v_item.qty < 1 or v_item.qty > 1000000 then raise exception 'Invalid quantity'; end if;
    select * into v_product from public.products where id = v_item.product_id and not archived for update;
    if not found then raise exception 'Product unavailable'; end if;
    if private.free_stock(v_item.product_id) < v_item.qty then raise exception 'Not enough free stock for %', v_product.name; end if;
    v_price := case when v_product.bulk_price > 0 then v_product.bulk_price else v_product.retail_price end;
    insert into public.bulk_order_items(order_id,product_id,qty,unit_price) values(v_id,v_item.product_id,v_item.qty,v_price);
    v_total := v_total + v_item.qty * v_price;
  end loop;
  update public.bulk_orders set total_amount = v_total where order_id = v_id;
  insert into public.audit_log(user_id,action) values(auth.uid(),'bulk order #' || v_id);
  return v_id;
end;
$$;

-- 4. Write holes: orders could be inserted directly with any total/number, bypassing create_bulk_order.
drop policy if exists orders_insert on public.bulk_orders;
revoke insert on public.bulk_orders from authenticated;

-- Resolved alerts stay resolved (reopening one would clash with a newer open alert); remarks are capped server-side.
create or replace function private.guard_alert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'resolved' and new.status is distinct from 'resolved' then raise exception 'Resolved alerts can''t be reopened'; end if;
  return new;
end;
$$;
create trigger guard_alert before update on public.alerts for each row execute function private.guard_alert();

-- Product sanity: bulk price is a discount (0 = use retail).
alter table public.products add constraint bulk_not_above_retail check (bulk_price = 0 or bulk_price <= retail_price) not valid;
