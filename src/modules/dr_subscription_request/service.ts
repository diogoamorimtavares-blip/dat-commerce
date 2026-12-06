import { MedusaService } from '@medusajs/framework/utils'
import DrSubscriptionRequest from './models/subscription-request'
import DrRetentionConfig from './models/retention-config'
class DrSubscriptionRequestModuleService extends MedusaService({ DrSubscriptionRequest, DrRetentionConfig }) {}
export default DrSubscriptionRequestModuleService
