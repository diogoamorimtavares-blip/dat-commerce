import { MedusaService } from '@medusajs/framework/utils'
import OfferVersionRecord from './models/offer-version'

class DrOfferModuleService extends MedusaService({ OfferVersionRecord }) {}
export default DrOfferModuleService
