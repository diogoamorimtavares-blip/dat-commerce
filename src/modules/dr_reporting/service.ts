import { MedusaService } from '@medusajs/framework/utils'
import DrReportingKey from './models/api-key'
import DrReportingAccessLog from './models/access-log'
import DrCostConfig from './models/cost-config'
class DrReportingModuleService extends MedusaService({ DrReportingKey, DrReportingAccessLog, DrCostConfig }) {}
export default DrReportingModuleService
