import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveTier } from './citizen-tiers.js'

test('every Patreon tier unlocks the card its price pays for', () => {
  const paid = [
    ['Supporter', 500, 'supporter'],
    ['Contributor', 1500, 'steward'],
    ['Steward', 2500, 'steward'],
    ['Patron', 5000, 'patron'],
    ['Benefactor', 10000, 'benefactor'],
    ['Founding Sponsor', 25000, 'benefactor'],
    ['Protocol Underwriter', 50000, 'benefactor'],
    ['Sovereign Backer', 100000, 'benefactor'],
  ]
  for (const [recognition, entitledCents, id] of paid) {
    assert.equal(resolveTier({ recognition, entitledCents }).id, id, recognition)
  }
})
