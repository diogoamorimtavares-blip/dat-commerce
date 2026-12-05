import { MedusaService } from '@medusajs/framework/utils'
import DrFulfilmentOutbox from './models/outbox'
class DrFulfilmentModuleService extends MedusaService({ DrFulfilmentOutbox }) {}
export default DrFulfilmentModuleService
