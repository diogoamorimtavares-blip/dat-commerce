import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateOffer, type OfferVersion } from './offer'

const { offers } = JSON.parse(readFileSync(new URL('./provisional-offers.json', import.meta.url), 'utf8')) as { offers: OfferVersion[] }

test('provisional offers are valid', () => {
  for (const o of offers) assert.deepEqual(validateOffer(o), [], o.offer_id)
})

test('rejects the 2026-11-22 defect: 3 pouches billed every 28 days', () => {
  const bad = structuredClone(offers[0])
  bad.tiers[1].subscription!.renewal.cadence_days = 28
  assert.match(validateOffer(bad).join(), /renews every 28d but ships 90d/)
})
