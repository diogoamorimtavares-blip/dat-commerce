import { Module } from '@medusajs/framework/utils'
import DrFulfilmentModuleService from './service'
export const DR_FULFILMENT_MODULE = 'dr_fulfilment'
export default Module(DR_FULFILMENT_MODULE, { service: DrFulfilmentModuleService })
