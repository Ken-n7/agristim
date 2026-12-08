import { createClient } from '@supabase/supabase-js'

export const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)
export const supabase = configured
  ? createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)
  : null

// Database/network errors → messages a store clerk can act on. Our own RPC messages (raise exception) pass through.
const friendly = { '23505': 'That already exists. Use a different name.', '23503': 'It is still used by other records, so it can’t be changed or removed.', '23514': 'A value is out of the allowed range.', '42501': 'You don’t have permission to do that.', PGRST301: 'Your session expired. Sign in again.' }
export async function unwrap(query) {
  let result
  try { result = await query } catch { throw new Error('Can’t reach the server. Check the internet connection and try again.') }
  const { data, error } = result
  if (error) throw new Error(friendly[error.code] || (/fetch|network/i.test(error.message) ? 'Can’t reach the server. Check the internet connection and try again.' : error.message))
  return data
}

// Quantities can be fractional (feeds sold by kg): show up to 3 decimals, no trailing zeros.
export function qty(value) {
  return new Intl.NumberFormat('en-PH', { maximumFractionDigits: 3 }).format(Number(value) || 0)
}

export function money(value) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value) || 0)
}

export function date(value) {
  return value ? new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' }) : '—'
}

export function dateTime(value) {
  return value ? new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'medium' }) : '—'
}

export function clock(value) {
  return value ? new Date(value).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '—'
}

export function philippineDay(value) {
  return new Date(value).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
}

export function csvDownload(name, headers, rows) {
  // Numbers go out raw (no ₱ or commas) so spreadsheets right-align them on the decimal point and can sum them.
  const escape = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
    let text = String(value ?? '')
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
    return `"${text.replaceAll('"', '""')}"`
  }
  const content = '\ufeff' + [headers, ...rows].map((row) => row.map(escape).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.append(anchor)
  anchor.click()
  setTimeout(() => { anchor.remove(); URL.revokeObjectURL(url) }, 1000)
}
