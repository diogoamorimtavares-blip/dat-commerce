import { ModuleProvider, Modules } from '@medusajs/framework/utils'
import AirwallexProviderService from './service'
export default ModuleProvider(Modules.PAYMENT, { services: [AirwallexProviderService as any] })
