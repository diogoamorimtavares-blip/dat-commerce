import { model } from '@medusajs/framework/utils'

/** One row per offer_id@version. `data` is the full OfferVersion (contracts/offer.ts). Orders snapshot offer_id@version. */
const OfferVersionRecord = model
  .define('dr_offer_version', {
    id: model.id({ prefix: 'droffer' }).primaryKey(),
    offer_id: model.text().index(),
    version: model.number(),
    status: model.text().default('provisional'),
    brand: model.text().index(),
    data: model.json(),
  })
  .indexes([{ on: ['offer_id', 'version'], unique: true }])

export default OfferVersionRecord
