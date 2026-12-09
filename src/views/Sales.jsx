import React, { useEffect, useRef, useState } from 'react'
import { Badge, Card, Empty, FormError, Notice, Table, useTable, useConfirm } from '../components'
import { date, money, philippineDay, qty, stockQty, supabase, unwrap } from '../lib/supabase'

function Receipt({ sale, onClose }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="modal receipt-dialog" aria-labelledby="receipt-title" onClose={onClose}>
    <div className="receipt">
      <h2 id="receipt-title">RJM Agrivet</h2>
      <p>Sale #{sale.id} · {sale.type}<br />{date(sale.created_at)}<br />Customer: {sale.customer || 'Walk-in'}</p>
      {sale.voided_at && <p className="receipt-void">VOIDED — {sale.void_reason}</p>}
      <table><tbody>{sale.sale_items?.map((i, n) => <tr key={n}><td>{qty(i.qty)} {i.sold_by==='kg'?'kg':i.products?.unit} × {i.products?.name || 'Product'}<small className="subline">@ {money(i.unit_price)}</small></td><td>{money(i.qty * i.unit_price)}</td></tr>)}</tbody></table>
      <p className="receipt-total"><span>Total</span><strong>{money(sale.total)}</strong></p>
      <p className="fine-print">Thank you for your purchase.</p>
    </div>
    <div className="form-actions"><button type="button" className="button" onClick={() => ref.current.close()}>Close</button><button type="button" className="button primary" autoFocus onClick={() => window.print()}>Print</button></div>
  </dialog>
}

export default function Sales({ profile, notify }) {
  const [ask, confirmDialog] = useConfirm()
  const products = useTable('products','id,name,unit,retail_price,bulk_price,kg_per_unit,kilo_price,archived',{order:'name',ascending:true})
  const batches = useTable('batches','product_id,qty_remaining,expiry')
  const reserved = useTable('bulk_order_items','product_id,qty,bulk_orders(order_status)')
  const sales = useTable('sales','id,type,customer,total,created_at,voided_at,void_reason,sale_items(qty,sold_by,unit_price,products(name,unit))',{order:'created_at',limit:60})
  const [type,setType] = useState('retail')
  const [customer,setCustomer] = useState('')
  const [items,setItems] = useState([{product_id:'',qty:'1',sold_by:'unit'}])
  const [busy,setBusy] = useState(false)
  const [formError,setFormError] = useState('')
  const [lineErrors,setLineErrors] = useState({})
  const [savedSale,setSavedSale] = useState(null)
  const [receipt,setReceipt] = useState(null)
  const today = philippineDay(Date.now())
  const available = products.rows.filter(p => !p.archived).map(p => ({
    ...p,
    stock:batches.rows.filter(b => b.product_id === p.id && (!b.expiry || b.expiry >= today)).reduce((sum,b) => sum + Number(b.qty_remaining),0)
      - reserved.rows.filter(r => r.product_id === p.id && !['Completed','Cancelled'].includes(r.bulk_orders?.order_status)).reduce((sum,r) => sum + r.qty,0),
  })).filter(p => p.stock > 0)
  const kpuOf = p => Number(p?.kg_per_unit)||0
  const isKg = (p,item) => Boolean(kpuOf(p)) && item.sold_by === 'kg'
  const capOf = (list,i) => {
    const p=available.find(p=>p.id===Number(list[i].product_id))
    if(!p) return null
    const used=list.reduce((sum,it,j)=>j!==i&&Number(it.product_id)===p.id?sum+(Number(it.qty)||0)/(isKg(p,it)?kpuOf(p):1):sum,0)
    const free=Math.max(p.stock-used,0)
    return isKg(p,list[i]) ? Math.floor(free*kpuOf(p)*100+1e-6)/100 : Math.floor(free+1e-9)
  }
  const priceOf = (p,item) => isKg(p,item) ? Number(p.kilo_price) : Number(type==='bulk'&&Number(p.bulk_price)>0?p.bulk_price:p.retail_price)
  const setItem = (i,key,value) => {
    const list=items.map((item,index) => index === i ? {...item,[key]:value,...(key==='product_id'?{sold_by:'unit'}:{})} : item)
    const cap=capOf(list,i)
    const over=cap!==null&&Number(list[i].qty)>cap
    if(over) list[i]={...list[i],qty:String(cap)}
    list[i]={...list[i],capped:over}
    setItems(list); setLineErrors({})
  }
  const estimate = items.reduce((sum,item) => {
    const p=available.find(p=>p.id===Number(item.product_id))
    return sum+(p ? Number(item.qty||0)*priceOf(p,item) : 0)
  },0)
  async function voidSale(sale) {
    const reason = await ask({ title:`Void sale #${sale.id}?`, message:`${money(sale.total)} will be removed from reports and the stock returned to the shelves. This can't be undone.`, input:'Reason', action:'Void sale', danger:true })
    if (!reason) return
    try {
      await unwrap(supabase.rpc('void_sale',{p_sale_id:sale.id,p_reason:reason}))
      await Promise.all([sales.reload(),batches.reload()])
      notify(`Sale #${sale.id} voided. Stock returned.`)
    } catch (issue) { notify(issue.message,true) }
  }
  async function submit(event) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setFormError('')
    setLineErrors({})
    setSavedSale(null)
    try {
      const lines=items.map(item=>({product_id:Number(item.product_id),qty:Number(item.qty),sold_by:item.sold_by==='kg'?'kg':'unit'}))
      const errors={}
      const requested=new Map()
      lines.forEach((line,index)=>{
        const product=available.find(p=>p.id===line.product_id)
        const kg=isKg(product,line)
        if(!product) errors[index]={...errors[index],product:'Choose an available product.'}
        if(kg?!(line.qty>=0.01)||Math.abs(line.qty*100-Math.round(line.qty*100))>1e-6:!Number.isInteger(line.qty)||line.qty<1) errors[index]={...errors[index],qty:kg?'Enter kilos with up to 2 decimals.':`Enter a whole number of ${product?.unit||'units'}`}
        else if(product){
          const next=(requested.get(line.product_id)||0)+line.qty/(kg?kpuOf(product):1)
          requested.set(line.product_id,next)
          if(next>product.stock+1e-9) errors[index]={...errors[index],qty:`Only ${kg?`${qty(capOf(items,index))} kg`:stockQty(capOf(items,index),product)} available.`}
        }
      })
      if(Object.keys(errors).length){setLineErrors(errors);throw new Error('Review the highlighted sale lines.')}
      if(!await ask({title:'Record sale?',message:`${lines.length} ${lines.length===1?'line':'lines'} · about ${money(estimate)}${customer.trim()?` for ${customer.trim()}`:''}. Stock is deducted right away and the sale can't be edited afterwards.`,action:'Record sale'})) return
      const id=await unwrap(supabase.rpc('record_sale',{p_type:type,p_customer:customer,p_items:lines}))
      let total=null
      try { const sale=await unwrap(supabase.from('sales').select('total').eq('id',id).single()); total=Number(sale.total) } catch { /* The sale was still recorded. */ }
      setSavedSale({id,total,lines:lines.length})
      setCustomer('')
      setItems([{product_id:'',qty:'1',sold_by:'unit'}])
      await Promise.all([sales.reload(),batches.reload()])
    } catch (issue) { setFormError(issue.message) }
    finally { setBusy(false) }
  }
  return <>{confirmDialog}{receipt && <Receipt sale={receipt} onClose={()=>setReceipt(null)} />}
    <p className="intro">Record a retail or bulk sale. Stock is deducted in one database transaction.</p>
    <div className="two-col wide-left">
    <Card title="Sales history"><Notice error={sales.error} loading={sales.loading} />{sales.rows.length ? <Table heads={['Date','Sale','Customer','Items','Total','']} rows={sales.rows.map(s=>[date(s.created_at),<span>#{s.id} · {s.type}{s.voided_at&&<> <Badge tone="danger">Voided</Badge></>}</span>,s.customer||'Walk-in',<span title={s.sale_items?.map(i=>`${qty(i.qty)} ${i.sold_by==='kg'?'kg':i.products?.unit} × ${i.products?.name||'Product'}`).join(', ')}>{s.sale_items?.length||0} items</span>,<strong className={s.voided_at?'struck':''}>{money(s.total)}</strong>,<div className="row-actions"><button type="button" className="text-link" onClick={()=>setReceipt(s)}>Receipt</button>{profile?.role==='owner'&&!s.voided_at&&<button type="button" className="text-link" onClick={()=>voidSale(s)}>Void</button>}</div>])} /> : !sales.loading && !sales.error && <Empty>There are no sales yet. Record the first sale above.</Empty>}</Card>
    <Card title="New sale">
      {savedSale && <div className="confirmation" role="status"><strong>Sale #{savedSale.id} recorded</strong><span>{savedSale.lines} {savedSale.lines===1?'line':'lines'}{savedSale.total !== null ? ` · ${money(savedSale.total)}` : ''}. Stock has been updated.</span><button type="button" className="text-link" disabled={!sales.rows.some(s=>s.id===savedSale.id)} onClick={()=>setReceipt(sales.rows.find(s=>s.id===savedSale.id))}>Print receipt</button><button type="button" className="text-link" onClick={()=>setSavedSale(null)}>Dismiss</button></div>}
      <form onSubmit={submit}>
        <FormError message={formError} />
        <Notice error={products.error || batches.error} />
        {!available.length && !products.loading && !batches.loading && !products.error && !batches.error && <div className="notice" role="status">No products can be sold right now: every batch is empty or expired. <a href="#stock" className="text-link">Add a delivery in Stock →</a></div>}
        <div className="form-grid">
          <label className="field"><span>Type</span><select value={type} onChange={e=>setType(e.target.value)}><option value="retail">Retail</option><option value="bulk">Bulk price</option></select></label>
          <label className="field"><span>Customer (optional)</span><input maxLength="100" value={customer} onChange={e=>setCustomer(e.target.value)} /></label>
        </div>
        <div className="line-items">
          <div className="line-head"><span>Product</span><span>Quantity</span><span>Amount</span><span></span></div>
          {items.map((item,i)=>{
            const p=available.find(p=>p.id===Number(item.product_id))
            const kg=isKg(p,item), cap=p?capOf(items,i):null, unit=kg?'kg':p?.unit
            return <div className="line-item" key={i}>
              <div className="line-field"><select aria-label={`Product for line ${i+1}`} aria-invalid={Boolean(lineErrors[i]?.product)} required value={item.product_id} onChange={e=>setItem(i,'product_id',e.target.value)}><option value="">Choose product…</option>{available.map(p=><option key={p.id} value={p.id}>{p.name} ({qty(p.stock)} {p.unit} left{kpuOf(p)?` · ${qty(p.stock*kpuOf(p))} kg`:''})</option>)}</select>{lineErrors[i]?.product && <small className="field-error">{lineErrors[i].product}</small>}</div>
              <div className="line-field"><div className="qty-group"><input aria-label={`Quantity for line ${i+1}`} aria-invalid={Boolean(lineErrors[i]?.qty)} required type="number" min={kg?'0.01':'1'} max={cap??undefined} step={kg?'0.01':'1'} value={item.qty} onChange={e=>setItem(i,'qty',e.target.value)} />{kpuOf(p)>0 && <select aria-label={`Sold by for line ${i+1}`} value={item.sold_by} onChange={e=>setItem(i,'sold_by',e.target.value)}><option value="unit">{p.unit}</option><option value="kg">kg</option></select>}</div>{p && <small className={item.capped||cap<(kg?0.01:1)?'field-hint warn':'field-hint'}>{item.capped||cap<(kg?0.01:1)?`Only ${kg?`${qty(cap)} kg`:stockQty(cap,p)} available`:`${kg?`${qty(cap)} kg`:stockQty(cap,p)} available`}</small>}{lineErrors[i]?.qty && <small className="field-error">{lineErrors[i].qty}</small>}</div>
              <strong>{money(p ? Number(item.qty||0)*priceOf(p,item) : 0)}</strong>
              <button type="button" className="icon-button" aria-label={`Remove line ${i+1}`} onClick={()=>setItems(items.filter((_,index)=>index!==i))}>×</button>
            </div>
          })}
        </div>
        <div className="sale-footer"><button type="button" className="button" onClick={()=>setItems([...items,{product_id:'',qty:'1',sold_by:'unit'}])}>+ Add line</button><div><span>Estimated total</span><strong>{money(estimate)}</strong><button disabled={busy||!items.length} className="button primary">{busy?'Recording…':'Record sale'}</button></div></div>
      </form>
    </Card>
    </div>
  </>
}
