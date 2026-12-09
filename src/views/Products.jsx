import React, { useState } from 'react'
import { Badge, Card, Empty, Field, FormError, Modal, Notice, Pager, Table, useTable, useConfirm } from '../components'
import { money, philippineDay, qty, stockQty, supabase, unwrap } from '../lib/supabase'

const blank = { name:'', category:'', unit:'', cost_price:'', retail_price:'', bulk_price:'', reorder_level:'5', kg:false, kg_per_unit:'', kilo_price:'' }
export default function Products({ profile, notify }) {
  const [ask, confirmDialog] = useConfirm()
  const products = useTable('products','*',{ order:'name', ascending:true })
  const categories = useTable('categories','*',{ order:'name', ascending:true })
  const batches = useTable('batches','product_id,qty_remaining,expiry',{ order:'id', ascending:true, limit:5000 })
  const prices = useTable('price_list','*',{ order:'id', ascending:true, limit:500 })
  const [form,setForm] = useState(null)
  const [category,setCategory] = useState('')
  const [search,setSearch] = useState('')
  const [mode,setMode] = useState('inventory')
  const [formError,setFormError] = useState('')
  const [saving,setSaving] = useState(false)
  const [priceSearch,setPriceSearch] = useState('')
  const [pricePage,setPricePage] = useState(0)
  const owner = profile.role === 'owner'
  async function save(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true); setFormError('')
    try {
      if (!categories.rows.some(c => c.name === form.category)) throw new Error('Choose a category from the list.')
      const kg = form.kg
      const values = { name:form.name.trim(),category:form.category,unit:form.unit.trim(),cost_price:Number(form.cost_price),retail_price:Number(form.retail_price),bulk_price:Number(form.bulk_price),reorder_level:Number(form.reorder_level), kg_per_unit:kg ? Number(form.kg_per_unit) : null, kilo_price:kg ? Number(form.kilo_price) : null }
      if (!values.name || !values.unit || Object.values(values).some(value => typeof value === 'number' && (!Number.isFinite(value) || value < 0))) throw new Error('Complete all fields with valid non-negative amounts.')
      if (kg && !(values.kg_per_unit > 0)) throw new Error('Kg per unit must be more than 0.')
      if (values.bulk_price !== 0 && values.bulk_price > values.retail_price) throw new Error('Bulk price must be 0 or no more than the retail price.')
      if (values.retail_price < values.cost_price && !await ask({ title:'Retail price below cost?', message:`Retail price is below cost (${money(values.retail_price)} vs ${money(values.cost_price)}), so each sale loses money.`, action:'Save anyway', danger:true })) return
      if (form.id) await unwrap(supabase.from('products').update(values).eq('id',form.id))
      else await unwrap(supabase.from('products').insert(values))
      setForm(null); products.reload(); notify('Product saved.')
    } catch (issue) { setFormError(issue.message) }
    finally { setSaving(false) }
  }
  async function toggle(row) {
    if (!row.archived && !await ask({ title:'Archive product?', message:`${row.name} will be hidden from sales and new deliveries. Its history is kept, and you can unarchive it later.`, action:'Archive' })) return
    try { await unwrap(supabase.from('products').update({ archived:!row.archived }).eq('id',row.id)); products.reload(); notify(`Product ${row.archived ? 'unarchived' : 'archived'}.`) }
    catch (issue) { notify(issue.message,true) }
  }
  async function addCategory(event) {
    event.preventDefault()
    const name = category.trim()
    if (!name || name.length > 50) return notify('Category must be 1–50 characters.',true)
    if (categories.rows.some(c => c.name.toLowerCase() === name.toLowerCase())) return notify('That category already exists.',true)
    try { await unwrap(supabase.from('categories').insert({ name })); categories.reload(); setCategory(''); notify('Category added.') }
    catch (issue) { notify(issue.message,true) }
  }
  const today = philippineDay(Date.now())
  const stock = {}
  batches.rows.forEach(b => { if (!b.expiry || b.expiry >= today) stock[b.product_id] = (stock[b.product_id] || 0) + Number(b.qty_remaining) })
  const shown = products.rows.filter(p => (p.name + ' ' + p.category).toLowerCase().includes(search.toLowerCase()))
  const filteredPrices = prices.rows.filter(p => [p.category,p.brand,p.product_name,p.variant].some(value => String(value||'').toLowerCase().includes(priceSearch.toLowerCase())))
  const pricePageSize = 25
  const shownPrices = filteredPrices.slice(pricePage*pricePageSize,(pricePage+1)*pricePageSize)
  return <>{confirmDialog}<div className="toolbar"><p className="intro">Manage stock items, prices, and categories.</p><div className="toolbar-actions"><button className={`button ${mode === 'inventory' ? 'selected' : ''}`} onClick={() => setMode('inventory')}>Inventory</button><button className={`button ${mode === 'price-list' ? 'selected' : ''}`} onClick={() => setMode('price-list')}>Reference price list</button>{owner && <button className="button primary" onClick={() => { setMode('inventory'); setFormError(''); setForm(blank) }}>+ Add product</button>}</div></div>{mode === 'inventory' ? <><div className="two-col wide-left"><Card title="Products" action={<input className="search" placeholder="Search products" value={search} onChange={e => setSearch(e.target.value)} />}><Notice error={products.error} loading={products.loading} /><Table heads={['Product','Category','Retail','Bulk','Reorder','Stock','Status',...(owner ? [''] : [])]} empty={search?'No matching products.':'No products yet. Add the first product.'} rows={shown.map(p => [<strong>{p.name}<small className="subline">{p.unit}</small></strong>,p.category,<>{money(p.retail_price)}{p.kg_per_unit && <small className="subline">{money(p.kilo_price)}/kg</small>}</>,money(p.bulk_price),p.reorder_level,<span className="num">{stockQty(stock[p.id] || 0, p)}</span>,(n => p.archived ? <Badge tone="neutral">Archived</Badge> : n <= 0 ? <Badge tone="danger">Out of stock</Badge> : n <= Number(p.reorder_level) ? <Badge tone="warn">Low stock</Badge> : <Badge tone="good">Available</Badge>)(stock[p.id] || 0),...(owner ? [<><button className="icon-button kebab" popoverTarget={`pm-${p.id}`} aria-label={`Options for ${p.name}`}>⋮</button><div popover="auto" id={`pm-${p.id}`} className="menu" onToggle={e => { const m = e.currentTarget; if (e.newState !== 'open') { window.removeEventListener('scroll', m._close, true); window.removeEventListener('resize', m._close); return } m._close = () => m.hidePopover(); window.addEventListener('scroll', m._close, true); window.addEventListener('resize', m._close); const r = document.querySelector(`[popovertarget="pm-${p.id}"]`).getBoundingClientRect(); e.currentTarget.style.top = `${r.bottom + 4}px`; e.currentTarget.style.left = `${Math.max(8, r.right - e.currentTarget.offsetWidth)}px` }}><button type="button" className="menu-item" onClick={e => { e.currentTarget.closest('[popover]').hidePopover(); (() => { setFormError(''); setForm({ ...p, kg:p.kg_per_unit != null, kg_per_unit:p.kg_per_unit ?? '', kilo_price:p.kilo_price ?? '' }) })() }}>Edit</button><button type="button" className="menu-item" onClick={e => { e.currentTarget.closest('[popover]').hidePopover(); toggle(p) }}>{p.archived ? 'Unarchive' : 'Archive'}</button></div></>] : [])])} /></Card><Card title="Categories"><Notice error={categories.error} loading={categories.loading} />{categories.rows.length ? <div className="chip-list">{categories.rows.map(c => <span className="chip" key={c.id}>{c.name}</span>)}</div> : <Empty />}{owner && <form onSubmit={addCategory} className="inline-form"><input placeholder="New category" maxLength="50" value={category} onChange={e => setCategory(e.target.value)} /><button className="button">Add</button></form>}</Card></div>{form && owner && <Modal title={form.id ? 'Edit product' : 'New product'} busy={saving} onClose={() => setForm(null)}><form onSubmit={save} className="form-grid"><FormError message={formError} /><Field label="Name"><input required maxLength="120" value={form.name} onChange={e => setForm({...form,name:e.target.value})} /></Field><Field label="Category"><select required value={form.category} onChange={e => setForm({...form,category:e.target.value})}><option value="">Choose…</option>{categories.rows.map(c => <option key={c.id}>{c.name}</option>)}</select></Field><Field label="Unit"><input required maxLength="20" placeholder="sack, bottle, piece" value={form.unit} onChange={e => setForm({...form,unit:e.target.value})} /></Field><label className="check"><input type="checkbox" checked={form.kg} onChange={e => setForm({...form,kg:e.target.checked})} /> Also sell by kg (open sack)</label>{form.kg && <><Field label={`Kg per ${form.unit.trim() || 'unit'}`}><input required type="number" min="0.001" max="1000000" step="0.001" value={form.kg_per_unit} onChange={e => setForm({...form,kg_per_unit:e.target.value})} /></Field><Field label="Price per kg"><input required type="number" min="0" max="99999999.99" step="0.01" value={form.kilo_price} onChange={e => setForm({...form,kilo_price:e.target.value})} /></Field></>}<Field label="Reorder at"><input required type="number" min="0" max="1000000" step="1" value={form.reorder_level} onChange={e => setForm({...form,reorder_level:e.target.value})} /></Field>{[['cost_price','Cost price'],['retail_price','Retail price'],['bulk_price','Bulk price (0 = use retail)']].map(([key,label]) => <Field key={key} label={label}><input required type="number" min="0" max="99999999.99" step="0.01" value={form[key]} onChange={e => setForm({...form,[key]:e.target.value})} /></Field>)}<div className="form-actions"><button type="button" className="button" onClick={() => setForm(null)}>Cancel</button><button className="button primary" disabled={saving}>{saving?'Saving…':'Save product'}</button></div></form></Modal>}</> : <Card title="Reference price list" action={<input className="search" aria-label="Search reference prices" placeholder="Search prices" value={priceSearch} onChange={event=>{setPriceSearch(event.target.value);setPricePage(0)}} />}><Notice error={prices.error} loading={prices.loading} /><Table heads={['Category','Brand','Product','Variant','Kilo','Sack','Half sack','Piece','10s']} empty={priceSearch?'No matching prices.':'No reference prices yet.'} rows={shownPrices.map(p => [p.category,p.brand,p.product_name,p.variant,money(p.price_per_kilo),money(p.price_per_sack),money(p.price_half_sack),money(p.price_per_piece),money(p.price_tie_by_10s)])} /><Pager page={pricePage} pageSize={pricePageSize} total={filteredPrices.length} onPage={setPricePage} /></Card>}</>
}
