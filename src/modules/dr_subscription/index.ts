import { Module } from '@medusajs/framework/utils'
import DrSubscriptionModuleService from './service'
export const DR_SUBSCRIPTION_MODULE = 'dr_subscription'
export default Module(DR_SUBSCRIPTION_MODULE, { service: DrSubscriptionModuleService })
