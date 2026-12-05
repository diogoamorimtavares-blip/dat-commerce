import { MedusaService } from '@medusajs/framework/utils'
import DrEventLog from './models/event-log'
import DrPaymentLedger from './models/payment-ledger'
import DrPaymentWebhook from './models/payment-webhook'
class DrEventModuleService extends MedusaService({ DrEventLog, DrPaymentLedger, DrPaymentWebhook }) {}
export default DrEventModuleService
