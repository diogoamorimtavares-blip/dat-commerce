import { Module } from '@medusajs/framework/utils'
import DrReportingModuleService from './service'
export const DR_REPORTING_MODULE = 'dr_reporting'
export default Module(DR_REPORTING_MODULE, { service: DrReportingModuleService })
