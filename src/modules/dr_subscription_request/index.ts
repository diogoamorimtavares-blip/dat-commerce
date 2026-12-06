import { Module } from '@medusajs/framework/utils'
import DrSubscriptionRequestModuleService from './service'
export const DR_SUBSCRIPTION_REQUEST_MODULE = 'dr_subscription_request'
export default Module(DR_SUBSCRIPTION_REQUEST_MODULE, { service: DrSubscriptionRequestModuleService })
