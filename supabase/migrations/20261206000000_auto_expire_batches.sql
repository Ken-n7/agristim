-- Automations: expired stock write-off, self-resolving alerts, 10-minute alert job, sensor log pruning.
-- Expired batches are written off as 'expired' losses, so their cost reaches loss reports
-- and their units stop counting as stock.
create or replace function private.expire_batches() returns void
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  for v in
    update public.batches b set qty_remaining = 0
    from public.batches old join public.products p on p.id = old.product_id
    where b.id = old.id and old.qty_remaining > 0 and old.expiry < private.today()
    returning old.id, old.product_id, old.qty_remaining as qty, p.cost_price
  loop
    insert into public.losses(product_id,qty,reason,amount) values(v.product_id,v.qty,'expired',v.qty * v.cost_price);
    insert into public.audit_log(user_id,action) values(null,'auto-expired batch ' || v.id || ' qty ' || v.qty);
  end loop;
end;
$$;
revoke all on function private.expire_batches() from public;

-- Alerts that open and close themselves: temperature back in range, overdue pickup orders.
alter table public.alerts drop constraint if exists alerts_type_check;
alter table public.alerts add constraint alerts_type_check check (type in ('temp','offline','low_stock','expiry','overdue_pickup'));

create or replace function private.auto_alerts() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.alerts a set status='resolved', remarks='Temperature back in range'
  from public.storage_units u, lateral (
    select t.temp_c, t.logged_at from public.temp_logs t where t.unit_id = u.id order by t.logged_at desc limit 1
  ) last
  where a.type='temp' and a.status <> 'resolved' and a.ref_id = u.id
    and last.logged_at > a.created_at and last.temp_c between u.min_c and u.max_c;

  insert into public.alerts(type,ref_id,message)
  select 'overdue_pickup', o.order_id, left(o.order_number || ' for ' || o.customer_name || ' was due ' || o.pickup_date::text || ' and is still ' || o.order_status, 255)
  from public.bulk_orders o
  where o.pickup_date < private.today() and o.order_status not in ('Completed','Cancelled')
  on conflict (type,ref_id) where status <> 'resolved' do nothing;
  update public.alerts a set status='resolved', remarks='Order ' || lower(o.order_status)
  from public.bulk_orders o
  where a.type='overdue_pickup' and a.status <> 'resolved' and a.ref_id = o.order_id
    and o.order_status in ('Completed','Cancelled');
end;
$$;
revoke all on function private.auto_alerts() from public;

-- Run both at the start of the alert job (and so also on manual refresh_alerts()).
do $$ declare d text := pg_get_functiondef('private.refresh_alerts_job()'::regprocedure); n text; begin
  if position('private.expire_batches' in d) > 0 then return; end if;
  n := regexp_replace(d, '\mbegin\M', 'begin perform private.expire_batches(); perform private.auto_alerts();');
  if n = d then raise exception 'could not hook automations into refresh_alerts_job'; end if;
  execute n;
end $$;

-- Every 10 minutes instead of hourly (offline sensors are flagged after 10 minutes),
-- and prune sensor readings older than a year each night. Skipped where pg_cron is unavailable.
do $$ begin
  if exists(select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('agristim-refresh-alerts', '*/10 * * * *', 'select private.refresh_alerts_job()');
    perform cron.schedule('agristim-prune-readings', '30 19 * * *', $q$delete from public.temp_logs where logged_at < now() - interval '1 year'$q$); -- 03:30 Manila
  end if;
end $$;
