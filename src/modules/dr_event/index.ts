import { Module } from '@medusajs/framework/utils'
import DrEventModuleService from './service'
export const DR_EVENT_MODULE = 'dr_event'
export default Module(DR_EVENT_MODULE, { service: DrEventModuleService })
