import { ModuleProvider, Modules } from '@medusajs/framework/utils'
import DrStripeProviderService from './service'
export default ModuleProvider(Modules.PAYMENT, { services: [DrStripeProviderService] })
