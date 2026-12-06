import React, { useEffect, useState } from 'react'
import { Badge, Card, Field, Modal, Notice, Table, useTable, useConfirm } from '../components'
import { supabase, unwrap, dateTime, clock } from '../lib/supabase'
import { TemperatureTrend } from '../components/Charts'

const blank={name:'',device_id:'',min_c:'2',max_c:'8'}
const ago=t=>{const m=Math.max(0,Math.round((Date.now()-new Date(t))/60000));return m<60?`${m} min ago`:m<1440?`${Math.round(m/60)} h ago`:`${Math.round(m/1440)} d ago`}

export default function Temperature({ profile, notify }) {
  const [ask, confirmDialog] = useConfirm()
  const units=useTable('storage_units','*',{order:'id',ascending:true})
  // ponytail: latest 100 readings across all units; a unit silent for hours drops out ("No recent readings"). Per-unit latest query if that matters.
  const logs=useTable('temp_logs','*',{order:'logged_at',limit:100})
  const [form,setForm]=useState(null)
  const [saving,setSaving]=useState(false)
  const [selectedUnit,setSelectedUnit]=useState('')
  const [view,setView]=useState('chart')
  const owner=profile.role==='owner'
  useEffect(()=>{const timer=setInterval(()=>logs.reload(),1000);return()=>clearInterval(timer)},[])
  async function save(event){event.preventDefault();if(saving)return;setSaving(true);try{
    const values={name:form.name.trim(),device_id:form.device_id.trim(),min_c:Number(form.min_c),max_c:Number(form.max_c)}
    if(!/^[A-Za-z0-9_.-]{1,40}$/.test(values.device_id)||!values.name||values.min_c< -60||values.max_c>100||values.min_c>=values.max_c)throw new Error('Check the device ID and temperature limits.')
    if(form.id)await unwrap(supabase.from('storage_units').update(values).eq('id',form.id))
    else await unwrap(supabase.from('storage_units').insert(values))
    setForm(null);units.reload();notify('Storage unit saved.')
  }catch(issue){notify(issue.message,true)}finally{setSaving(false)}}
  async function remove(unit){if(!await ask({title:'Delete storage unit?',message:`${unit.name} and all its sensor readings will be permanently deleted.`,action:'Delete unit',danger:true}))return;try{await unwrap(supabase.from('storage_units').delete().eq('id',unit.id));units.reload();logs.reload();notify('Storage unit deleted.')}catch(issue){notify(issue.message,true)}}
  const latest=units.rows.map(u=>{const reading=logs.rows.find(l=>l.unit_id===u.id);const offline=!reading||Date.now()-new Date(reading.logged_at).getTime()>600000;const out=reading&&(Number(reading.temp_c)<Number(u.min_c)||Number(reading.temp_c)>Number(u.max_c));return {...u,reading,offline,out}})
  const chartUnit=units.rows.find(u=>String(u.id)===selectedUnit)||units.rows[0]
  const unitLogs=chartUnit ? logs.rows.filter(l=>l.unit_id===chartUnit.id) : []
  const trend=unitLogs.slice().reverse()
  const outOfRange=l=>Number(l.temp_c)<Number(chartUnit.min_c)||Number(l.temp_c)>Number(chartUnit.max_c)

  const sensors=<div className="sensor-grid">{latest.map(u=><div className={`sensor-card${u.offline?' offline':u.out?' out':''}`} key={u.id}>
    <div className="sensor-top"><span>◉</span><Badge tone={u.offline||u.out?'danger':'good'}>{u.offline?'Offline':u.out?'Out of range':'Normal'}</Badge></div>
    <h2>{u.name}</h2>
    <strong>{u.offline?'—':`${u.reading.temp_c}°C`}</strong>
    <small>Safe range {u.min_c}–{u.max_c}°C</small>
    <small>{u.reading?(u.offline?`Last reading ${u.reading.temp_c}°C · ${ago(u.reading.logged_at)}`:`Updated ${ago(u.reading.logged_at)}`):'No recent readings'}</small>
  </div>)}</div>

  const history=chartUnit&&<Card title="Temperature history" action={<div className="history-controls">
    <select className="table-select" aria-label="Storage unit" value={chartUnit.id} onChange={e=>setSelectedUnit(e.target.value)}>{units.rows.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
    <div className="segmented" role="tablist">{[['chart','Chart'],['table','Readings']].map(([key,label])=><button key={key} type="button" role="tab" aria-selected={view===key} className={`button small ${view===key?'selected':''}`} onClick={()=>setView(key)}>{label}</button>)}</div>
  </div>}>
    <Notice error={logs.error} loading={logs.loading} />
    {view==='chart'
      ? (trend.length ? <TemperatureTrend labels={trend.map(l=>clock(l.logged_at))} readings={trend.map(l=>Number(l.temp_c))} min={Number(chartUnit.min_c)} max={Number(chartUnit.max_c)} /> : <p className="fine-print">No readings for this unit yet. Check its device ID and sensor connection.</p>)
      : <div className="readings-scroll"><Table heads={['Time','Temperature','Humidity']} empty="No readings for this unit yet. Check its device ID and sensor connection." rows={unitLogs.map(l=>[dateTime(l.logged_at),outOfRange(l)?<Badge tone="danger">{l.temp_c}°C</Badge>:`${l.temp_c}°C`,l.humidity===null?'—':`${l.humidity}%`])} /></div>}
    <p className="fine-print">Showing this unit’s readings among the latest 100 records.</p>
  </Card>

  const storage=owner&&<Card title="Storage units" action={<button type="button" className="button small primary" onClick={()=>setForm(blank)}>+ Add unit</button>}>
    <div className="unit-list">{units.rows.map(u=><div key={u.id}><strong>{u.name}<small className="subline">{u.device_id} · {u.min_c}–{u.max_c}°C</small></strong><button className="text-link" onClick={()=>setForm(u)}>Edit</button><button className="text-link" onClick={()=>remove(u)}>Delete</button></div>)}</div>
  </Card>

  return <>{confirmDialog}<p className="intro">Live readings from storage units. Sensors post to the Vercel API endpoint using a secret key.</p>
    {owner ? <div className="two-col wide-left"><div>{sensors}{history}</div>{storage}</div> : <>{sensors}{history}</>}
    {form&&<Modal title={form.id?'Edit storage unit':'Add storage unit'} busy={saving} onClose={()=>setForm(null)}><form className="form-grid" onSubmit={save}>
      <Field label="Name"><input required maxLength="80" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} /></Field>
      <Field label="Device ID"><input required maxLength="40" value={form.device_id} onChange={e=>setForm({...form,device_id:e.target.value})} /></Field>
      <div className="form-grid two"><Field label="Minimum °C"><input required type="number" step="0.01" min="-60" max="100" value={form.min_c} onChange={e=>setForm({...form,min_c:e.target.value})} /></Field><Field label="Maximum °C"><input required type="number" step="0.01" min="-60" max="100" value={form.max_c} onChange={e=>setForm({...form,max_c:e.target.value})} /></Field></div>
      <div className="form-actions"><button className="button" type="button" disabled={saving} onClick={()=>setForm(null)}>Cancel</button><button className="button primary" disabled={saving}>{saving?'Saving…':'Save unit'}</button></div>
    </form></Modal>}
  </>
}
