import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateOffer, type OfferVersion } from './offer'

const file = JSON.parse(readFileSync(new URL('./provisional-offers.json', import.meta.url), 'utf8')) as { offers: OfferVersion[]; superseded_offers?: OfferVersion[]; formula1_offers?: OfferVersion[] }
const { offers } = file

test('provisional offers are valid (served, superseded and Formula 1 versions)', () => {
  for (const o of [...offers, ...(file.superseded_offers ?? []), ...(file.formula1_offers ?? [])]) assert.deepEqual(validateOffer(o), [], `${o.offer_id}@${o.version}`)
})

test('without the explicit owner override, 3 pouches every 28 days is rejected', () => {
  // single-product pack (v6): 3 pouches of one product = 90 days
  const bad = structuredClone(file.superseded_offers!.find(o => o.offer_id === 'ritora-relax')!)
  bad.tiers[1].subscription!.renewal.cadence_days = 28
  bad.tiers[1].subscription!.renewal.multi_user = false
  assert.match(validateOffer(bad).join(), /renews every 28d but ships 90d/)
  // complementary pack (v7): 2 Vesper + 1 Baseline is checked per SKU — the 2 Vesper last 60 days
  const mixed = structuredClone(offers[0])
  mixed.tiers[1].subscription!.renewal.cadence_days = 28
  mixed.tiers[1].subscription!.renewal.multi_user = false
  assert.match(validateOffer(mixed).join(), /renews every 28d but ships 60d/)
})
