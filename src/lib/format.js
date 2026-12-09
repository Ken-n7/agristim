// Quantities can be fractional (feeds sold by kg): show up to 3 decimals, no trailing zeros.
export function qty(value) {
  return new Intl.NumberFormat('en-PH', { maximumFractionDigits: 3 }).format(Number(value) || 0)
}

// Stock is stored as fractional units; show a part-sack as kg, e.g. 8.5 -> "8 sack + 25 kg".
export function stockQty(value, product) {
  const v = Number(value) || 0, per = Number(product?.kg_per_unit), unit = product?.unit ?? ''
  if (!(per > 0)) return `${qty(v)} ${unit}`.trim()
  let whole = Math.floor(v + 1e-6)
  let kg = Math.max(0, Math.round((v - whole) * per * 100) / 100)
  if (kg >= per) { whole += 1; kg = 0 }
  if (kg === 0) return `${qty(whole)} ${unit}`.trim()
  return whole === 0 ? `${qty(kg)} kg` : `${qty(whole)} ${unit} + ${qty(kg)} kg`
}
