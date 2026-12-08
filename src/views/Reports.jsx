import React, { useEffect, useState } from 'react'
import { Card, Field, Notice, Table, useTable } from '../components'
import { csvDownload, money, philippineDay, qty, supabase, unwrap } from '../lib/supabase'
import { SalesTrend, TopProducts } from '../components/Charts'

const r2 = value => Math.round((Number(value) || 0) * 100) / 100
// CSV: money always with 2 decimals (lines up on the decimal point), quantities to 4 decimals (kg sold as part of a sack).
const peso = value => r2(value).toFixed(2)
const amount = value => Math.round((Number(value) || 0) * 10000) / 10000
// Line amounts are rounded per line, the way the database totals a sale, so report totals match receipts.
const lineRevenue = i => r2(Number(i.qty) * Number(i.unit_price))
const lineCost = i => r2(Number(i.qty) * Number(i.unit_cost))
const stamp = value => new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Manila' }).slice(0, 16)
const num = value => <span className="num">{qty(value)}</span>
const cash = value => <span className="num">{money(value)}</span>
const dayAfter = day => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return `${d.toISOString().slice(0, 10)}T00:00:00+08:00`
}

export default function Reports() {
  const today = philippineDay(Date.now())
  const [type, setType] = useState('sales')
  const [from, setFrom] = useState(() => `${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const [sales, setSales] = useState([])
  const [lossRows, setLossRows] = useState([])
  const [rangeLoading, setRangeLoading] = useState(false)
  const [rangeError, setRangeError] = useState('')
  const invalid = from > to
  const products = useTable('products', 'id,name,category,unit,cost_price,retail_price,archived,kg_per_unit', { order: 'name', ascending: true })
  const batches = useTable('batches', 'product_id,batch_no,qty_remaining,expiry', { order: 'id' })

  useEffect(() => {
    if (invalid) { setSales([]); setLossRows([]); setRangeLoading(false); setRangeError(''); return }
    let cancelled = false
    setRangeLoading(true); setRangeError('')
    async function fetchPages(makeQuery) {
      const all = []
      for (let offset = 0; ; offset += 1000) {
        const page = await unwrap(makeQuery().range(offset, offset + 999)) || []
        all.push(...page)
        if (page.length < 1000) break
      }
      return all
    }
    Promise.all([
      fetchPages(() => supabase.from('sales').select('id,type,customer,total,user_id,created_at,voided_at,sale_items(id,product_id,qty,sold_by,base_qty,unit_price,unit_cost,products(name,unit)),profiles!sales_user_id_fkey(full_name,email)').gte('created_at', `${from}T00:00:00+08:00`).lt('created_at', dayAfter(to)).order('created_at', { ascending: true })),
      fetchPages(() => supabase.from('losses').select('product_id,qty,reason,amount,created_at').gte('created_at', `${from}T00:00:00+08:00`).lt('created_at', dayAfter(to)).order('created_at', { ascending: true }))
    ]).then(([nextSales, nextLosses]) => {
      if (!cancelled) { setSales(nextSales); setLossRows(nextLosses) }
    }).catch(error => { if (!cancelled) { setSales([]); setLossRows([]); setRangeError(error.message) } })
      .finally(() => { if (!cancelled) setRangeLoading(false) })
    return () => { cancelled = true }
  }, [from, to, invalid])

  const product = id => products.rows.find(p => String(p.id) === String(id))
  let headers = [], screenRows = [], csvRows = [], chart = null, summary = null
  if (type === 'sales') {
    headers = ['Date', 'Transactions', 'Quantity sold', 'Revenue', 'Cost', 'Profit']
    const grouped = {}
    sales.filter(s => !s.voided_at).forEach(s => {
      const day = philippineDay(s.created_at), g = grouped[day] ||= { count: 0, qty: 0, revenue: 0, cost: 0 }
      g.count++
      ;(s.sale_items || []).forEach(i => { g.qty += Number(i.base_qty) || 0; g.revenue += lineRevenue(i); g.cost += lineCost(i) })
    })
    const daily = Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b))
    const total = daily.reduce((a, [, v]) => ({ count: a.count + v.count, qty: a.qty + v.qty, revenue: a.revenue + v.revenue, cost: a.cost + v.cost }), { count: 0, qty: 0, revenue: 0, cost: 0 })
    const base = daily.map(([d, v]) => ({ d, ...v }))
    base.push({ d: 'TOTAL', ...total })
    screenRows = base.map(v => [v.d, num(v.count), num(v.qty), cash(v.revenue), cash(v.cost), cash(v.revenue - v.cost)])
    csvRows = base.map(v => [v.d, v.count, amount(v.qty), peso(v.revenue), peso(v.cost), peso(v.revenue - v.cost)])
    summary = { ...total, profit: total.revenue - total.cost }
    if (daily.length) chart = <SalesTrend labels={daily.map(([d]) => d)} revenue={daily.map(([, v]) => v.revenue)} profit={daily.map(([, v]) => v.revenue - v.cost)} />
  } else if (type === 'detail') {
    headers = ['Date/time', 'Sale #', 'Type', 'Customer', 'Cashier', 'Product', 'Qty', 'Sold by', 'Unit price', 'Revenue', 'Cost', 'Profit']
    const detail = sales.filter(s => !s.voided_at).flatMap(s => (s.sale_items || []).map(i => {
      const p = i.products || product(i.product_id), q = Number(i.qty) || 0, revenue = lineRevenue(i), cost = lineCost(i)
      return { values: [stamp(s.created_at), s.id, s.type, s.customer || '—', s.profiles?.full_name || s.profiles?.email || '—', p?.name || 'Unknown', q, i.sold_by === 'kg' ? 'kg' : p?.unit || 'unit', Number(i.unit_price) || 0, revenue, cost, revenue - cost] }
    }))
    const total = detail.reduce((a, r) => ({ revenue: a.revenue + r.values[9], cost: a.cost + r.values[10], profit: a.profit + r.values[11] }), { revenue: 0, cost: 0, profit: 0 })
    const totalValues = ['TOTAL', '', '', '', '', '', '', '', '', total.revenue, total.cost, total.profit]
    const decorate = v => v.map((x, i) => x === '' ? x : i === 6 ? num(x) : i >= 8 ? cash(x) : x)
    screenRows = [...detail.map(r => decorate(r.values)), decorate(totalValues)]
    csvRows = [...detail.map(r => r.values.map((x, i) => i === 6 ? amount(x) : i >= 8 ? peso(x) : x)), totalValues.map((x, i) => i >= 9 ? peso(x) : x)]
    const count = new Set(sales.filter(s => !s.voided_at).map(s => s.id)).size
    summary = { count, revenue: total.revenue, cost: total.cost, profit: total.profit }
  } else if (type === 'best') {
    headers = ['Product', 'Qty sold', 'Revenue', 'Cost', 'Profit']
    const grouped = {}
    sales.filter(s => !s.voided_at).forEach(s => (s.sale_items || []).forEach(i => {
      const id = String(i.product_id), g = grouped[id] ||= { qty: 0, revenue: 0, cost: 0 }
      g.qty += Number(i.base_qty) || 0; g.revenue += lineRevenue(i); g.cost += lineCost(i)
    }))
    const ranked = Object.entries(grouped).sort((a, b) => b[1].qty - a[1].qty)
    const total = ranked.reduce((a, [, v]) => ({ qty: a.qty + v.qty, revenue: a.revenue + v.revenue, cost: a.cost + v.cost }), { qty: 0, revenue: 0, cost: 0 })
    const base = ranked.map(([id, v]) => [product(id)?.name || 'Unknown', v.qty, v.revenue, v.cost, v.revenue - v.cost])
    base.push(['TOTAL', total.qty, total.revenue, total.cost, total.revenue - total.cost])
    screenRows = base.map(r => [r[0], num(r[1]), cash(r[2]), cash(r[3]), cash(r[4])])
    csvRows = base.map(r => [r[0], amount(r[1]), peso(r[2]), peso(r[3]), peso(r[4])])
    const count = new Set(sales.filter(s => !s.voided_at).map(s => s.id)).size
    summary = { count, revenue: total.revenue, cost: total.cost, profit: total.revenue - total.cost }
    if (ranked.length) chart = <TopProducts labels={ranked.slice(0, 8).map(([id]) => product(id)?.name || 'Unknown')} quantities={ranked.slice(0, 8).map(([, v]) => v.qty)} />
  } else if (type === 'stock') {
    headers = ['Product', 'Category', 'In stock', 'Unit', 'Value at cost', 'Value at retail']
    const base = products.rows.filter(p => !p.archived).map(p => {
      const stock = batches.rows.filter(b => String(b.product_id) === String(p.id)).reduce((sum, b) => sum + (Number(b.qty_remaining) || 0), 0)
      return [p.name, p.category || '—', stock, p.unit, stock * (Number(p.cost_price) || 0), stock * (Number(p.retail_price) || 0)]
    })
    const total = base.reduce((a, r) => ({ qty: a.qty + r[2], cost: a.cost + r[4], retail: a.retail + r[5] }), { qty: 0, cost: 0, retail: 0 })
    base.push(['TOTAL', '', total.qty, '', total.cost, total.retail])
    screenRows = base.map(r => [r[0], r[1], num(r[2]), r[3], cash(r[4]), cash(r[5])])
    csvRows = base.map(r => [r[0], r[1], amount(r[2]), r[3], peso(r[4]), peso(r[5])])
  } else if (type === 'losses') {
    headers = ['Date', 'Product', 'Reason', 'Quantity', 'Cost']
    const base = lossRows.map(l => [philippineDay(l.created_at), product(l.product_id)?.name || 'Unknown', l.reason || '—', Number(l.qty) || 0, Number(l.amount) || 0])
    const total = base.reduce((a, r) => ({ qty: a.qty + r[3], cost: a.cost + r[4] }), { qty: 0, cost: 0 })
    base.push(['TOTAL', '', '', total.qty, total.cost])
    screenRows = base.map(r => [r[0], r[1], r[2], num(r[3]), cash(r[4])])
    csvRows = base.map(r => [r[0], r[1], r[2], amount(r[3]), peso(r[4])])
  } else {
    headers = ['Product', 'Batch', 'Quantity', 'Expiry']
    const base = batches.rows.filter(b => Number(b.qty_remaining) > 0 && b.expiry).sort((a, b) => a.expiry.localeCompare(b.expiry)).map(b => [product(b.product_id)?.name || 'Unknown', b.batch_no || '—', Number(b.qty_remaining) || 0, b.expiry])
    const total = base.reduce((sum, r) => sum + r[2], 0)
    base.push(['TOTAL', '', total, ''])
    screenRows = base.map(r => [r[0], r[1], num(r[2]), r[3]])
    csvRows = base.map(r => [r[0], r[1], amount(r[2]), r[3]])
  }
  const onDownload = () => csvDownload(`agristim-${type}-${from}_to_${to}.csv`, headers, csvRows)
  const summaryText = summary && <><span>Total sales <strong>{qty(summary.count)}</strong></span><span>Total revenue <strong>{money(summary.revenue)}</strong></span><span>Total cost <strong>{money(summary.cost)}</strong></span><span>Total profit <strong>{money(summary.profit)}</strong></span></>
  const loadError = rangeError || products.error || batches.error
  const loading = rangeLoading || products.loading || batches.loading

  return <><p className="intro">Review sales, inventory, losses, and expiry for a selected date range. Download reports as CSV.</p><Card title="Report" action={<button className="button primary" onClick={onDownload} disabled={invalid}>↓ Download CSV</button>}><div className="report-filters"><Field label="Report"><select value={type} onChange={e => setType(e.target.value)}><option value="sales">Sales by day</option><option value="detail">Sales detail</option><option value="best">Best selling</option><option value="stock">Inventory value</option><option value="losses">Losses</option><option value="expiry">Batches & expiry</option></select></Field>{['sales', 'detail', 'best', 'losses'].includes(type) && <><Field label="From"><input type="date" value={from} max={today} onChange={e => setFrom(e.target.value)} /></Field><Field label="To"><input type="date" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} /></Field></>}</div>{invalid && <div className="notice error" role="alert">From date must be on or before the To date.</div>}<Notice error={loadError} loading={loading} />{!invalid && !loadError && summary && !loading && <p className="report-summary">{summaryText}</p>}{!invalid && !loadError && !loading && chart}<Table heads={headers} rows={invalid || loadError || loading ? [] : screenRows} /></Card><p className="fine-print">Sales reports exclude voided transactions. Quantities follow each product’s stock unit where applicable.</p></>
}
