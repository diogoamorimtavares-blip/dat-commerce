import { MedusaService } from '@medusajs/framework/utils'
import OfferVersionRecord from './models/offer-version'
import FunnelVersionRecord from './models/funnel-version'

class DrOfferModuleService extends MedusaService({ OfferVersionRecord, FunnelVersionRecord }) {}
export default DrOfferModuleService
