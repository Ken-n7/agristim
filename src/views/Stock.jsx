import React, { useState } from 'react'
import { Badge, Card, Field, FormError, Modal, Notice, Table, useTable, useConfirm } from '../components'
import { date, money, philippineDay, qty, supabase, unwrap } from '../lib/supabase'

export default function Stock({ notify }) {
  const [ask, confirmDialog] = useConfirm()
  const products = useTable('products','id,name,unit,archived,cost_price,kg_per_unit',{order:'name',ascending:true})
  const units = useTable('storage_units','id,name',{order:'name',ascending:true})
  const batches = useTable('batches','*',{order:'received_at',limit:100})
  const losses = useTable('losses','*',{order:'created_at',limit:50})
  const [incoming,setIncoming] = useState({ product_id:'',qty:'',supplier:'',unit_id:'',expiry:'' })
  const [outgoing,setOutgoing] = useState({ batch_id:'',qty:'',reason:'expired' })
  const [busy,setBusy] = useState(false)
  const [modal,setModal] = useState(null)
  const [tab,setTab] = useState('batches')
  const [stockInError,setStockInError] = useState('')
  const [stockOutError,setStockOutError] = useState('')
  const [lossWarn,setLossWarn] = useState(false)
  const product = id => products.rows.find(p => p.id === id)
  const lossBatch = batches.rows.find(b => b.id === Number(outgoing.batch_id))
  const lossLeft = lossBatch ? Number(lossBatch.qty_remaining) : 0
  async function stockIn(event) {
    event.preventDefault(); if (busy) return
    const n = Number(incoming.qty)
    if (!Number.isInteger(n) || n < 1 || n > 1000000) return setStockInError('Quantity must be a whole number from 1 to 1,000,000.')
    if (incoming.expiry && incoming.expiry < philippineDay(Date.now())) return setStockInError('Expiry date cannot be in the past.')
    setBusy(true); setStockInError('')
    try {
      const id = await unwrap(supabase.rpc('stock_in',{p_product_id:Number(incoming.product_id),p_qty:n,p_batch_no:null,p_supplier:incoming.supplier || null,p_unit_id:incoming.unit_id ? Number(incoming.unit_id) : null,p_expiry:incoming.expiry || null}))
      let message = 'Delivery added to stock.'
      try { const row = await unwrap(supabase.from('batches').select('batch_no').eq('id',id).single()); if (row?.batch_no) message = `Delivery added as batch ${row.batch_no}` } catch {}
      setIncoming({ product_id:'',qty:'',supplier:'',unit_id:'',expiry:'' }); setModal(null); batches.reload(); notify(message)
    } catch (issue) { setStockInError(issue.message) } finally { setBusy(false) }
  }
  async function stockOut(event) {
    event.preventDefault(); if (busy) return
    const batch = lossBatch, n = Number(outgoing.qty)
    if (!batch) return setStockOutError('Choose a batch.')
    if (!(n > 0) || n > lossLeft) return setStockOutError(`Quantity must be more than 0 and at most ${qty(lossLeft)}.`)
    setStockOutError('')
    if (!await ask({ title:'Record loss?', message:`Remove ${qty(n)} ${product(batch?.product_id)?.unit || 'units'} of ${product(batch?.product_id)?.name || 'this product'} (batch ${batch?.batch_no || outgoing.batch_id}) as ${outgoing.reason}. This can't be undone.`, action:'Record loss', danger:true })) return
    setBusy(true); setStockOutError('')
    try {
      await unwrap(supabase.rpc('stock_out',{p_batch_id:Number(outgoing.batch_id),p_qty:n,p_reason:outgoing.reason}))
      setOutgoing({batch_id:'',qty:'',reason:'expired'}); setLossWarn(false); setModal(null); setTab('losses'); batches.reload(); losses.reload(); notify('Loss recorded.')
    } catch (issue) { setStockOutError(issue.message) } finally { setBusy(false) }
  }
  function openLoss(batch_id) { setOutgoing({ batch_id:String(batch_id), qty:'', reason:'damaged' }); setStockOutError(''); setLossWarn(false); setModal('loss') }
  return <>{confirmDialog}<div className="toolbar"><p className="intro">Each delivery becomes a batch. Sales use the earliest non-expired stock first. Expired stock is written off automatically.</p><div className="toolbar-actions"><button type="button" className="button" onClick={() => openLoss('')}>Record loss</button><button type="button" className="button primary" onClick={() => { setStockInError(''); setModal('delivery') }}>+ New delivery</button></div></div><Card title={tab === 'batches' ? 'Batches' : 'Loss history'} action={<div className="segmented" role="tablist">{[['batches','Batches'],['losses','Loss history']].map(([key,label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={`button small ${tab === key ? 'selected' : ''}`} onClick={() => setTab(key)}>{label}</button>)}</div>}>{tab === 'batches' ? <><Notice error={batches.error} loading={batches.loading} /><Table heads={['Product','Batch','Remaining','Expiry','Storage','Received','']} rows={batches.rows.map(b => [product(b.product_id)?.name || 'Unknown',<strong><code>{b.batch_no}</code></strong>,<span className="num">{qty(b.qty_remaining)} / {qty(b.qty_received)} {product(b.product_id)?.unit || ''}{product(b.product_id)?.kg_per_unit ? ` (${qty(Number(b.qty_remaining)*Number(product(b.product_id).kg_per_unit))} kg)` : ''}</span>,b.expiry || '—',units.rows.find(u => u.id === b.unit_id)?.name || 'Shelf',date(b.received_at),b.qty_remaining > 0 && <button type="button" className="text-link" onClick={() => openLoss(b.id)}>Record loss</button>])} /></> : <><Notice error={losses.error} loading={losses.loading} /><Table heads={['Date','Product','Reason','Quantity','Cost']} rows={losses.rows.map(l => [date(l.created_at),product(l.product_id)?.name || 'Unknown',<Badge tone="danger">{l.reason}</Badge>,qty(l.qty),money(l.amount)])} /></>}</Card>{modal === 'delivery' && <Modal title="New delivery" onClose={() => setModal(null)}><form className="form-grid" onSubmit={stockIn}><FormError message={stockInError} /><Field label="Product"><select required value={incoming.product_id} onChange={e => setIncoming({...incoming,product_id:e.target.value})}><option value="">Choose…</option>{products.rows.filter(p => !p.archived).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field><Field label="Quantity"><input required type="number" min="1" max="1000000" step="1" value={incoming.qty} onChange={e => setIncoming({...incoming,qty:e.target.value})} /></Field><p className="field-hint">Batch number: assigned automatically on save (e.g. CHI-261209-00042)</p><Field label="Supplier"><input maxLength="100" value={incoming.supplier} onChange={e => setIncoming({...incoming,supplier:e.target.value})} /></Field><Field label="Expiry"><input type="date" min={philippineDay(Date.now())} value={incoming.expiry} onChange={e => setIncoming({...incoming,expiry:e.target.value})} /></Field><Field label="Storage"><select value={incoming.unit_id} onChange={e => setIncoming({...incoming,unit_id:e.target.value})}><option value="">Shelf / no cold storage</option>{units.rows.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field><div className="form-actions"><button disabled={busy} className="button primary">{busy?'Saving…':'Add to stock'}</button></div></form></Modal>}{modal === 'loss' && <Modal title="Record a loss" onClose={() => setModal(null)}><form className="form-grid" onSubmit={stockOut}><FormError message={stockOutError} /><Field label="Batch"><select required value={outgoing.batch_id} onChange={e => { setOutgoing({...outgoing,batch_id:e.target.value}); setLossWarn(false) }}><option value="">Choose…</option>{batches.rows.filter(b => b.qty_remaining > 0).map(b => <option key={b.id} value={b.id}>{product(b.product_id)?.name} · {b.batch_no} · {qty(b.qty_remaining)} left</option>)}</select></Field><Field label="Quantity"><input required type="number" min="0.01" max={lossBatch ? lossLeft : undefined} step="0.01" value={outgoing.qty} onChange={e => { const v = e.target.value, over = lossBatch && Number(v) > lossLeft; setLossWarn(Boolean(over)); setOutgoing({...outgoing,qty:over ? String(lossLeft) : v}) }} />{lossWarn ? <small className="field-hint warn">Only {qty(lossLeft)} left in this batch</small> : lossBatch && <small className="field-hint">{qty(lossLeft)} {product(lossBatch.product_id)?.unit || ''} left</small>}</Field><Field label="Reason"><select value={outgoing.reason} onChange={e => setOutgoing({...outgoing,reason:e.target.value})}><option value="expired">Expired</option><option value="damaged">Damaged</option><option value="spoiled">Spoiled</option></select></Field><div className="form-actions"><button disabled={busy} className="button danger">{busy?'Saving…':'Record loss'}</button></div></form></Modal>}</>
}
