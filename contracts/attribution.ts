/**
 * Attribution + experiments. Captured by the storefront (first/last touch),
 * sent on CreateSession, stored on the Medusa cart → order → subscription →
 * every renewal (renewals reference attribution_id). Owner: Commerce (storage),
 * Storefront (capture), Growth (naming conventions / UTM templates).
 */
export interface Touch {
  at: string
  landing_path: string
  referrer?: string
  utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; utm_term?: string
  fbclid?: string; fbc?: string; fbp?: string; ttclid?: string; gclid?: string
}

export interface AttributionRecord {
  attribution_id: string           // uuid minted on first touch
  first_touch: Touch
  last_touch: Touch
  /** Parsed from the ad naming convention (Growth owns the convention). */
  creative_id?: string; angle?: string; hook?: string; format?: string
  publisher?: string               // brand page / creator / editorial identity
  ad_id?: string; adset_id?: string; campaign_id?: string
  market: 'es' | 'fr'
  device: 'mobile' | 'desktop' | 'tablet'
  /** Passed by the BFF from the request (CF-Connecting-IP / User-Agent) for Meta CAPI user_data. Never shown to the client. */
  client_ip_address?: string
  client_user_agent?: string
}

/** Four-arm test sequence (owner research §13); persistent per visitor. */
export type FunnelArm =
  | 'A_storefront_pdp__standard_checkout'   // control
  | 'B_dr_pdp__standard_checkout'
  | 'C_dr_pdp__dr_checkout'
  | 'D_presell__dr_pdp_or_checkout'

export interface ExperimentContext {
  experiment_id: string
  arm: FunnelArm
  page_version: string             // e.g. "dr-pdp-relax@3"
  checkout_version: 'standard@1' | 'dr-onepage@1'
}
