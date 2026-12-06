import webpush from 'web-push'
import { adminClient, result } from '../server/supabase.js'

const URGENT = { temp: 'Temperature alert', offline: 'Sensor offline' }

// Push keys live in public.push_keys (server-only). Generated on first use so no secret is ever configured by hand.
async function keys(db) {
  const read = () => db.from('push_keys').select('public_key,private_key').eq('id', 1).maybeSingle()
  let { data, error } = await read()
  if (error) throw error
  if (!data) {
    const fresh = webpush.generateVAPIDKeys()
    const { error: insertError } = await db.from('push_keys').upsert({ id: 1, public_key: fresh.publicKey, private_key: fresh.privateKey }, { onConflict: 'id', ignoreDuplicates: true })
    if (insertError) throw insertError
    ;({ data, error } = await read())
    if (error) throw error
  }
  return data
}

// GET: the public key phones subscribe with.
// POST { alert_id } (database trigger): pushes a fresh, unresolved urgent alert once to every active user's phone.
// POST { test: true } with a signed-in user's token: a test notification to that user's phones only.
export default async function handler(request, response) {
  if (!['GET', 'POST'].includes(request.method)) return result(response, 405, { error: 'Method not allowed' })
  try {
    const db = adminClient()
    const { public_key: publicKey, private_key: privateKey } = await keys(db)
    if (request.method === 'GET') return result(response, 200, { publicKey })
    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {}
    let query = db.from('push_subscriptions').select('endpoint,p256dh,auth,profiles!inner(active)').eq('profiles.active', true)
    let message
    if (Number.isInteger(body.alert_id)) {
      const { data: claimed, error } = await db.from('alerts').update({ pushed_at: new Date().toISOString() })
        .eq('id', body.alert_id).is('pushed_at', null).neq('status', 'resolved').in('type', Object.keys(URGENT))
        .gt('created_at', new Date(Date.now() - 15 * 60000).toISOString()).select('type,ref_id,message')
      if (error) throw error
      if (!claimed.length) return result(response, 200, { sent: 0 })
      const alert = claimed[0]
      message = { title: URGENT[alert.type], body: alert.message, tag: `${alert.type}-${alert.ref_id ?? ''}` }
    } else {
      const token = request.headers.authorization?.replace(/^Bearer /i, '')
      const { data: auth, error } = token ? await db.auth.getUser(token) : { data: {} }
      if (error || !auth?.user || body.test !== true) return result(response, 401, { error: 'Unauthorized' })
      query = query.eq('user_id', auth.user.id)
      message = { title: 'AgriSTIM', body: 'Phone notifications are working.', tag: 'test' }
    }
    const { data: subscriptions, error } = await query
    if (error) throw error
    webpush.setVapidDetails('https://agristim.vercel.app', publicKey, privateKey)
    const payload = JSON.stringify(message)
    const outcomes = await Promise.allSettled(subscriptions.map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, urgency: 'high' })))
    const gone = subscriptions.filter((s, i) => [404, 410].includes(outcomes[i].reason?.statusCode)).map(s => s.endpoint)
    if (gone.length) await db.from('push_subscriptions').delete().in('endpoint', gone)
    return result(response, 200, { sent: outcomes.filter(o => o.status === 'fulfilled').length, removed: gone.length })
  } catch (error) {
    console.error('push failed', error)
    return result(response, 500, { error: 'Push failed' })
  }
}
