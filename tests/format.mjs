import assert from 'node:assert/strict'
import { stockQty } from '../src/lib/format.js'

const sack = { unit: 'sack', kg_per_unit: 50 }
assert.equal(stockQty(8.5, sack), '8 sack + 25 kg')
assert.equal(stockQty(9.9, sack), '9 sack + 45 kg')
assert.equal(stockQty(0.1, sack), '5 kg')
assert.equal(stockQty(3, sack), '3 sack')
assert.equal(stockQty(2.5, { unit: 'sack' }), '2.5 sack')
assert.equal(stockQty(8.99999999, sack), '9 sack')
console.log('format ok')
