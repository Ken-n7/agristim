import React, { useEffect, useState } from 'react'
import { Badge, Card, Notice, Table, useTable, useConfirm } from '../components'
import { date, supabase, unwrap } from '../lib/supabase'

const keyBytes = key => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - key.length % 4) % 4)), c => c.charCodeAt(0))

// Turns on phone notifications for urgent alerts (temperature, sensor offline) on this device.
function PhoneNotifications({ notify }) {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const iphoneBrowser = /iPhone|iPad|iPod/.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches
  const [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (supported) navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).then(s => setOn(Boolean(s))) }, [])
  async function run(task, done) {
    setBusy(true)
    try { await task(); notify(done) } catch (issue) { notify(issue.message, true) } finally { setBusy(false) }
  }
  const enable = () => run(async () => {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications were not allowed. Turn them on in this browser\'s site settings.')
    const reg = await navigator.serviceWorker.ready
    const { publicKey } = await fetch('/api/push').then(r => r.ok ? r.json() : Promise.reject(new Error('Notification service is unavailable. Try again later.')))
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
    const { endpoint, keys } = sub.toJSON()
    await unwrap(supabase.rpc('save_push_subscription', { p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth }))
    setOn(true)
  }, 'Phone notifications are on for this device.')
  const disable = () => run(async () => {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription()
    if (sub) { await unwrap(supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint)); await sub.unsubscribe() }
    setOn(false)
  }, 'Phone notifications are off for this device.')
  const test = () => run(async () => {
    const { data: { session } } = await supabase.auth.getSession()
    const response = await fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` }, body: JSON.stringify({ test: true }) })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error || 'Test notification failed.')
    if (!payload.sent) throw new Error('No phone received it. Turn notifications off and on again.')
  }, 'Test notification sent.')
  if (iphoneBrowser && !supported) return <div className="notice push-notice">To get alerts on this iPhone, tap Share → <strong>Add to Home Screen</strong>, then open AgriSTIM from the home screen and turn on notifications here.</div>
  if (!supported) return null
  return <div className="notice push-notice">
    <span>{on ? 'This device gets a notification when a temperature or sensor-offline alert opens.' : 'Get a notification on this device when a temperature or sensor-offline alert opens.'}</span>
    <span className="row-actions">{on && <button type="button" className="button small" disabled={busy} onClick={test}>Send test</button>}<button type="button" className={`button small ${on ? '' : 'primary'}`} disabled={busy} onClick={on ? disable : enable}>{on ? 'Turn off' : 'Turn on phone notifications'}</button></span>
  </div>
}

export default function Alerts({ notify }) {
  const [ask, confirmDialog] = useConfirm()
  const alerts=useTable('alerts','*',{order:'created_at',limit:200})
  const [filter,setFilter]=useState('active')
  const [remarks,setRemarks]=useState({})
  const [pending,setPending]=useState({})
  const [errors,setErrors]=useState({})
  const rows=alerts.rows.filter(a=>filter==='all'||(filter==='active'?a.status!=='resolved':a.status==='resolved'))
  async function update(alert,status){
    if(pending[alert.id])return
    const note=(remarks[alert.id]??alert.remarks??'').trim()
    if(status==='resolved'&&!note){setErrors(current=>({...current,[alert.id]:'Write the action taken before resolving.'}));return}
    if(!await ask(status==='resolved'
      ?{title:'Resolve alert?',message:`"${alert.message}" will be closed with the note: ${note}. Resolved alerts can't be reopened.`,action:'Resolve'}
      :{title:'Acknowledge alert?',message:`"${alert.message}" will be marked as seen. It stays active until resolved.`,action:'Acknowledge'}))return
    setPending(current=>({...current,[alert.id]:true}))
    setErrors(current=>({...current,[alert.id]:''}))
    try{
      await unwrap(supabase.from('alerts').update({status,remarks:note||null}).eq('id',alert.id))
      await alerts.reload()
      notify(status==='resolved'?'Alert resolved.':'Alert acknowledged.')
    }catch(issue){setErrors(current=>({...current,[alert.id]:issue.message}))}
    finally{setPending(current=>({...current,[alert.id]:false}))}
  }
  return <>{confirmDialog}<PhoneNotifications notify={notify} />
    <div className="toolbar"><p className="intro">Acknowledge issues and record what was done to resolve them.</p><div className="toolbar-actions">{['active','resolved','all'].map(value=><button key={value} className={`button ${filter===value?'selected':''}`} onClick={()=>setFilter(value)}>{value[0].toUpperCase()+value.slice(1)}</button>)}</div></div>
    <Card title={`${rows.length} ${filter==='all'?'':`${filter} `}alerts`}><Notice error={alerts.error} loading={alerts.loading} /><Table heads={['Date','Type','Message','Status','Action']} empty={filter==='resolved'?'No resolved alerts yet.':filter==='all'?'No alerts recorded yet.':'No active alerts. All clear.'} rows={rows.map(a=>[
      date(a.created_at),
      <Badge tone={a.type==='temp'?'danger':'warn'}>{a.type.replace('_',' ')}</Badge>,
      a.message,
      <Badge tone={a.status==='open'?'danger':a.status==='ack'?'warn':'good'}>{a.status}</Badge>,
      a.status==='resolved'?(a.remarks||'—'):<div className="alert-action"><input aria-label={`Action taken for ${a.message}`} aria-invalid={Boolean(errors[a.id])} placeholder="Action taken" maxLength="255" value={remarks[a.id]??a.remarks??''} onChange={e=>{setRemarks({...remarks,[a.id]:e.target.value});setErrors({...errors,[a.id]:''})}} /><button className="button small" disabled={Boolean(pending[a.id])} onClick={()=>update(a,'ack')}>{pending[a.id]?'Saving…':'Acknowledge'}</button><button className="button small primary" disabled={Boolean(pending[a.id])} onClick={()=>update(a,'resolved')}>Resolve</button>{errors[a.id]&&<small className="field-error" role="alert">{errors[a.id]}</small>}</div>,
    ])} /></Card>
  </>
}
