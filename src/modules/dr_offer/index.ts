import { Module } from '@medusajs/framework/utils'
import DrOfferModuleService from './service'
export const DR_OFFER_MODULE = 'dr_offer'
export default Module(DR_OFFER_MODULE, { service: DrOfferModuleService })
