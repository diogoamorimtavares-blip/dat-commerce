import { MedusaService } from '@medusajs/framework/utils'
import DrSubscription from './models/subscription'
import DrSubscriptionCommandLog from './models/command-log'
class DrSubscriptionModuleService extends MedusaService({ DrSubscription, DrSubscriptionCommandLog }) {}
export default DrSubscriptionModuleService
