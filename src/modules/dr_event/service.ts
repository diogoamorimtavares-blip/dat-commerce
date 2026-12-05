import { MedusaService } from '@medusajs/framework/utils'
import DrEventLog from './models/event-log'
class DrEventModuleService extends MedusaService({ DrEventLog }) {}
export default DrEventModuleService
