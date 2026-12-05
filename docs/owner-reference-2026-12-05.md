# Ritora / DAT Commerce — direct-response brand, acquisition and checkout master reference
Research snapshot: 5 December 2026. Updated with Healthletic protocol PDPs, Purely Nutrient, creative intelligence and the Ritora launch brief. For DAT Commerce / Medusa, CreativeFactory, TuttiBear and Ritora.

## 0. Executive direction — read first
Ritora should be evaluated as an international, science-led direct-response supplement brand, not a gummies-only brand. Gummies are a delivery format; the brand should own a customer need, a credible formulation and a repeatable routine. Start with existing Relax and Metabolism inventory, while designing for capsules, softgels, powders, drops and multi-product routines. Keep TuttiBear's existing consumer brand and live acquisition operation separate.

**Commercial mandate:** launch Spain and France first, build a pathway to US acquisition, target 50 new paid subscribers/day across initial markets, and optimize for realized 90-day contribution, successful renewals and affordable acquisition rather than day-one ROAS alone. Build 30–100 distinct initial creative executions across native statics, image ads and video, released in budget-appropriate waves. Initial build sprint target is 1–2 days for an executable prototype; real launch depends on tested checkout, payment onboarding and stock. Do not promise revenue, timing or conversion gains from competitor screenshots.

**Execution style:** aggressive commercial testing, clear product-led copy, minimal bureaucracy, no repeated generic warnings, no unnecessary approval layers or new platforms. Ground copy in real formulation, evidence and customer experience; resolve actual material issues once and keep unrelated development moving. Do not build fake reviews, undisclosed renewals, false scarcity or misleading medical promises. Do not swap models to bypass safeguards. Keep provider costs, live spend and production releases under explicit owner control.

**Technical mandate:** retain existing Astro storefront and DAT PIM/OS/Factory where useful; prototype Medusa on a separate VPS service with custom checkout, versioned offers, recurring billing and an adapter to existing Shopify fulfillment. No production migration or replacement of live subscribers in the initial sprint. Use a single shared checkout engine for multiple brands, markets and funnel presentations. Do not add Payload or another CMS merely because competitors use it.

## Evidence and route registry
| URL | Role | Evidence / status |
|---|---|---|
| https://healthletic.io/ | Brand storefront | Public page retrieved; Shopify assets and Shopify store terms |
| https://healthletic.io/products/bones-01 | Shopify Bones PDP | Indexed product page retrieved |
| https://healthletic.io/products/body-protection-compound-bpc-157 | Shopify BPC PDP | Indexed reference, also available with variant=49061161468252 |
| https://shop.healthletic.io/products/bones | Medusa Bones PDP | Owner screenshots; web reader could not retrieve |
| https://shop.healthletic.io/products/body-protection-compound | Medusa BPC PDP | Public indexed page retrieved; owner mobile screenshot |
| https://shop.healthletic.io/checkout | General checkout | Owner screenshots, including delivery step; web reader could not retrieve |
| https://shop.healthletic.io/checkout-bpc | Dedicated BPC checkout route | Owner reports mobile-only availability; mobile flow documented in 14:28–14:30 screenshots; desktop restriction and experiment assignment not independently verified |
| https://healthletic.io/pages/bpc-quiz-offer-shoulder | Shoulder-specific quiz offer page | Public page retrieved; quiz entry and routing not established |
| https://www.rigbyjs.com/case-studies/healthletic | Technical architecture | Implementer's published case study |
| https://www.trustpilot.com/review/healthletic.io | Customer experience | Public page retrieved; allegations are customer reports, not verified transactions |
| https://healthletic.io/pages/terms-and-conditions | Shopify terms | Public page retrieved |
| https://shop.healthletic.io/pages/terms-and-conditions | Medusa terms | Indexed reference |
| https://healthletic.io/products/ultimate-pomegranate-extract | Single-product clinical-style PDP | Desktop screenshot 14:38:13; direct web retrieval unavailable |
| https://healthletic.io/products/ultimate-acid-barrier-protective-raft-formula?variant=59210470654300 | Single-product mechanism PDP | Desktop screenshot 14:38:16; direct web retrieval unavailable |
| https://healthletic.io/products/the-calm-reflux-protocol | Two-product, duration-based protocol | Desktop screenshot 14:38:19; direct web retrieval unavailable |
| https://healthletic.io/products/the-clean-arteries-protocol | Two-product, duration-based protocol | Desktop screenshot 14:38:21; direct web retrieval unavailable |
| https://cdn.shopify.com/s/files/1/0784/8358/7420/files/Five_Most_Promising_Supplements_Of_2025.pdf?v=1736716978 | Educational ebook / lifecycle reference | User supplied; PDF not retrievable here, contents not reviewed; personal marketing identifiers stripped |
| https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&is_targeted_country=false&media_type=all&q=healthletic.io&search_type=keyword_unordered&sort_data%5Bmode%5D=relevancy_monthly_grouped&sort_data%5Bdirection%5D=desc | Healthletic active ad research | User supplied; import and verify in browser / authorized export |
| https://adlibraryspy.com/shops/shp_969377c92ee764272b1b40ca9845f455 | Healthletic competitor intelligence | User supplied; direct retrieval unavailable |
| https://purelynutrient.com/pages/pp-1-copy-for-makm | Black seed oil acquisition PDP variant | Public text retrieved 5 Dec; dynamic bundle prices not exposed by text reader |
| https://purelynutrient.com/pages/ebso | Alternative PDP layout | Earlier owner screenshot; price and subscription toggle observed, route not independently rechecked |
| https://order.purelynutrient.com/checkout-new-bottle-b | Dedicated external checkout | User supplied; direct retrieval unavailable; earlier checkout screenshot is a reference, exact route association unverified |
| https://www.rigbyjs.com/services/multi-store-ecommerce | Shared multi-store architecture reference | User supplied, review during technical spike |
| https://www.rigbyjs.com/case-studies/novodom | Medusa/PIM/OMS/ERP modular architecture | Earlier owner screenshots |
| https://medusajs.com/ | Commerce engine | Official project reference |
| https://docs.medusajs.com/learn/deployment/general | Self-host deployment | Official documentation reference; validate version-specific setup |
| https://github.com/payloadcms/payload/tree/main | Optional CMS reference | Evaluate only if existing content tools cannot meet requirements |

## Offer and journey observations
- Owner's mobile BPC screenshot: seasonal hero, product gallery, benefit bullets, review count, Get Offer CTA. Owner reports route /checkout-bpc and mobile-only availability; the subsequent mobile checkout is documented below. Exact redirect and device logic are not independently verified.
- Indexed Medusa BPC page instead exposes subscription and 1/3/5 bottle bundle selection and Add to cart. Its displayed prices were $95.95 / $191.90 / $287.85 respectively. Do not treat cached values as current checkout quotes or infer renewals from them.
- Shoulder quiz offer: tailored sales copy and the same three bundle sizes; one-time and subscription price pairs. This shows an angle-specific offer page, not proof of a functioning quiz entry or routing.
- Bones checkout from owner screenshots: 5 bottles subscription $109.65 + $8.95 shipping = $118.60 initial payment; recurring subtotal $109.65. Three-bottle alternative $75.68 + $8.95. Cart labels the plan monthly. These are screenshot observations, not completed charges. Renewal shipping, taxes, exact date and future price require verification.
- Standard checkout: express wallets above contact and delivery; payment choices repeated below. Order summary includes recurring subtotal. User's screenshots show both Shopify and Medusa-related technologies, but technology detection alone cannot prove routing from every Shopify page.
- Public review profile displayed 3.6/5, 992 reviews at retrieval. Reports include unexpected recurring charges, cancellation/refund difficulty and also positive support experiences. Track consent, refunds, disputes and cancellations as economic variables, not just gross billings.

## Architecture — attributed to Rigby
The implementation partner reports a hybrid migration: Medusa owns new checkout/subscriptions; Shopify remains for legacy subscriptions and fulfillment via custom order synchronization. Primer routes payments, Payload manages storefront content, and lifecycle and attribution tools connect to the new engine. It describes a native custom subscription module, vaulted off-session payments, self-service changes and retry logic, with deduplication and recovery safeguards. Rigby reports a relative checkout-conversion increase of roughly 30% in the first month and annual GMV above $24m; these are vendor-reported, not independently audited. Processor fees, infrastructure and engineering costs remain. The custom sync plugin's public availability is not established.

## Browser capture protocol — outstanding
Run without paying or submitting personal/payment details. Use desktop and mobile browsers, fresh sessions, same geography/currency, then repeat with returning session; record any naturally assigned experiment variant. For each URL capture viewport, entry URL, timestamp, CTA text, DOM/visible offer, final URL after CTA, cart lines, delivery interval, initial and recurring amounts, renewal quantity and date, wallets available, shipping/tax, whether the cart is skipped, and whether a one-time option is offered. Compare default state against an explicitly chosen one-time purchase. Capture checkout without completing payment. Keep redacted screenshots and a reference ID. Check public links to cancellation and subscription portal; do not infer backend events from the visible interface. Distinguish device layout, traffic-source routing and randomized testing; a single screenshot cannot establish split testing.

## DAT implementation recommendations (not confirmed existing capabilities)
- Keep existing Astro storefronts and /o/ acquisition pages. Do not add a CMS simply to mimic the reference. Reusable buy box and checkout components, versioned offers and page content, shared commerce backend.
- Support normal PDP/cart/checkout, acquisition PDP/direct checkout, and angle/quiz/advertorial-to-dedicated checkout. A product-specific URL should load a configured offer, not fork the checkout code.
- Explicit subscription choice, clear charge now and later, quantity/frequency aligned to supply, easy skip/pause/cancel. Configure acquisition quantity/price independently from renewal quantity/price and next billing date. Do not reproduce unwanted renewals, unsupported claims or fabricated social proof.
- Use supported payment-provider hosted fields/vaulting, eligible express wallets, and authorized processor routing; never store raw card details. Ensure token portability is contractual/technical before relying on it. No assumption that Shop Pay or local methods support recurring payments on the new stack.
- Pilot Ritora first, with Shopify/Appstle legacy subscribers untouched. Sync paid orders into existing fulfillment with idempotent external IDs, consistent inventory ownership and refund reconciliation. Prevent double billing and duplicate Purchase events.
- Experiment IDs: brand, market, ad, angle, page/version, offer/version, checkout/version, device, processor, initial/renewal type. Measure checkout completion, paid order contribution, first-order CAC, subscription take rate, payment acceptance, first and subsequent renewal, 30/60/90-day realized contribution, refunds/disputes, churn and payback. Evaluate mobile direct checkout against standard checkout with matched traffic and offers; do not optimize solely on first-order conversion.
- Save this research in the existing Factory reference library and DAT Commerce documentation when an owner chooses the destination; no production changes made in this research.


## Mobile dedicated checkout — additional evidence, 5 December 2026, 14:28–14:30
Source: ten owner-provided mobile screenshots (BPC product page, checkout, order summary and policy modal). No purchase was submitted or verified. Personal form data is intentionally excluded from this research note.

### Observed journey
Product PDP with GET OFFER CTA → dedicated product-specific sales checkout, with a reduced header (brand and support contact) and no conventional cart step shown. Checkout sequence: product gallery and offer framing; benefits and review-rating strip; reservation countdown and delivery message; bundle selection; subscription explanation and secondary one-time link; express PayPal and Apple Pay; customer information; delivery address; card/Apple Pay payment; recurring-charge notice and complete-purchase button; policy/guarantee links; expandable order summary; customer reviews; differentiators; FAQs; footer. Refund policy opens in a modal. Owner reports that this checkout only works on mobile; device gating, traffic-source rules and A/B allocation remain unverified.

### Bundle configuration (USD)
| Bundle | Quantity | Reference total shown | Initial bundle price | Evidence |
|---|---:|---:|---:|---|
| Buy 2 Get 1 Free | 3 | $317.85 | $191.90 | Selected by default, listed first; $63.97/unit rounded; free shipping shown |
| Buy 1 | 1 | $105.95 | $95.95 | Second position; no free-shipping badge on this option |
| Buy 3 Get 2 Free | 5 | $529.75 | $287.85 | Inferred from displayed $57.57/unit × 5; free shipping shown; not checked in final summary |

Selected three-bottle cart: $191.90 subtotal, WELCOME5 −$5.00, $0.00 shipping and $0.00 tax shown, $186.90 grand total. This is a displayed quote, not a completed charge or a verification of tax treatment. Cart identifies three bottles as a subscription. Page states refills every four weeks; recurring price/quantity and first renewal date are not explicitly itemized in the supplied screenshots. Do not equate the first-order coupon with recurring savings. One-time purchase is available as a secondary text link; its resulting prices were not captured.

### What to adopt and improve
- One configurable direct-response checkout template alongside a standard checkout, with mobile-first layout and product-specific offer content. No duplicated checkout engines or hardcoded product routes required.
- Offer selection and checkout in one page, express payment above manual entry, reusable product gallery, verified reviews, authentic guarantees, FAQs and policy dialogs. Keep a compact total and explicit first/next payment, quantity and interval adjacent to both express and manual payment buttons; make one-time choice easy and subscription consent affirmative. Do not copy unverified health claims, testimonials, false stock timers or inconsistent savings/guarantee copy.
- Match replenishment interval to the quantity actually consumed. For three 30-day pouches, 90-day refills are a sensible default unless a clearly chosen multi-user or alternative schedule applies. Acquisition bundles, recurring quantity, price, shipping and cadence remain separate fields.
- Compare standard PDP/cart/checkout against GET OFFER → direct checkout, and separately test offer architecture. Capture device, funnel/offer version, payment method, subscription consent, first-order contribution, 30/60/90-day realized contribution, renewal success, refunds and chargebacks. Do not assume the competitor's mobile funnel converts better without data.
- Screenshot policy modal describes approval and return inspection and specifically offers refunds for damaged products; visible excerpt does not fully establish the advertised 60-day satisfaction promise. Ensure our own guarantee and policy agree.


## 8. New Healthletic references — single products versus protocols
Source: four desktop screenshots supplied 5 Dec, 14:38. These are marketing displays, not clinical evidence, verified inventory, completed payments or audited sales.

| Reference | Offer selection visible | Initial displayed USD prices | Renewal evidence |
|---|---|---|---|
| Ultimate Pomegranate Extract | 1 / 3 / 5 bottles; middle selected; subscription toggle | $25.95 / $52.35 / $75.95 | Frequency and actual renewal charge not visible |
| Ultimate Acid Barrier | 1 / 3 / 5 bottles; middle selected; subscription upgrade toggle | $33 / $52 / $76 | Frequency and actual renewal charge not visible |
| Calm Reflux Protocol | 1 / 3 / 5 months; middle selected; subscription toggle | $52.95 / $99 / $139 | Selected 3-month plan says ships every 3 months; $1.10/day shown |
| Clean Arteries Protocol | 1 / 3 / 5 months; middle selected; subscription toggle | $61.95 / $115 / $149 | Selected 3-month plan says ships every 3 months; $1.28/day shown |

**Pattern A — single-product acquisition:** clinical-looking product photography, ingredient or mechanism differentiation, compact benefit bullets, prominent savings, recurring purchase selector, 1/3/5 quantity ladder and prominent CTA. Hero gallery operates as a sequence of sales assets, not merely product photographs. The reference totals and percent savings vary across pages and may not share the same basis. Verify each offer mathematically instead of copying labels or inventory bars.

**Pattern B — routine/protocol acquisition:** two complementary products sold as one routine; sell duration rather than bottles; lead with the routine and expected use, highlight middle tier, show daily cost and replenishment cadence. This is especially relevant to a premium brand that can expand formats over time. Do not repeat competitors' disease-treatment copy or imply clinical verification without substantiation. A protocol name is commercial organization, not a medical prescription.

**Key distinction:** the mobile BPC flow labels its three-bottle bundle as renewing every four weeks, whereas the two protocol PDPs display shipments every three months. This is evidence of different visible offer architectures, not proof of the actual billing implementation. In our system, initial and renewal quantities, price, interval, shipping and next bill date must be separate, validated configuration fields. No accidental monthly delivery of a three-month personal supply.

### Visual evidence registry
- `Screenshot 2026-12-05 at 14.38.13.webp` — Pomegranate: clinical-style hero, ingredient concentration emphasis, bundle ladder.
- `Screenshot 2026-12-05 at 14.38.16.webp` — Acid Barrier: mechanism illustration, structured offer selector.
- `Screenshot 2026-12-05 at 14.38.19.webp` — Calm Reflux: two-product protocol, duration ladder.
- `Screenshot 2026-12-05 at 14.38.21.webp` — Clean Arteries: complementary products and per-day framing.
These filenames refer to the screenshots supplied in chat; images are not embedded in this Markdown. Attach them alongside this file when sending to Claude if its session cannot see them.

## 9. Purely Nutrient — second independent reference
The supplied `/pages/pp-1-copy-for-makm` page was retrievable. It uses a product gallery, ingredient-origin differentiation, testimonial/rating presentation, compact buy box, recurring refill note, a satisfaction guarantee and a long-form mechanism/FAQ sequence. The retrieved text shows one-pack refills every 30 days at $39.99 per unit; dynamic selections and current checkout totals were not retrieved. Earlier screenshots show a different state with a two-pack refill note, three quantity choices and welcome savings. Do not assume they are identical variants.

Earlier checkout screenshot: selected Buy 2 Get 1 Free, product subtotal $71.91 after a 10% first-order discount, shipping protection $3.95, total $75.86 before shipping address; it labels delivery every 28 days. Express Google Pay, Apple Pay and PayPal, card payment and trust content are visible. Earlier PDP screenshot said a two-pack refill every 30 days at $39.99 each. This discrepancy must be captured per offer version; the actual renewal charge is unknown. The specific external checkout link could not be opened here.

Study the relationship between the educational pre-sell, the offer box, initial checkout, subscription confirmation, lifecycle emails and renewal. The screenshot's preselected shipping protection is not a pattern to copy: any paid add-on must be genuinely optional and selected by the customer. Compare guarantees and savings consistency at every stage.

## 10. Ritora positioning, product roadmap and offer architecture
### Brand direction
Evaluate Ritora name, domain, brand architecture, audience, tone and packaging as a single system. Recommend three coherent visual directions (science-led premium, modern clinical/minimal, and premium natural science), then pick one based on positioning and speed. White/off-white base, strong readable type, a consistent dark brand color and product-category accents are a sensible starting hypothesis, not a locked design. Avoid a candy-first identity and avoid imitating Healthletic's actual brand assets. Compare Resilia, Healthletic, Purely Nutrient and the current Ritora storefront; use StefanBrain research in the existing repository. Verify real domain availability and trademarks before committing to a rename. Keep current physical packaging for launch if viable; new design can follow in the next production batch. Do not render misleading packaging in live ads.

### Product architecture
| Track | Launch priority | Commercial rationale |
|---|---|---|
| Relax and Metabolism | First | Existing products; validate demand, formula-specific positioning, inventory, subscription and replenishment economics |
| Complementary routine bundles | Next | Combine products only when use patterns and formula compatibility make sense; raise AOV and retention rather than adding unrelated items |
| Capsules, softgels, liquid drops, powders | Research | Format flexibility and access to new categories; avoid constraining future brand to gummies |
| Pomegranate, digestive wellness, joint mobility, cardiovascular nutrition, healthy aging | Research candidates | Use demand, supplier cost, repeat usage, evidence, competition and market fit to rank; not launch authorization or endorsement of treatment claims |

Score every candidate on demand, creative angle breadth, landed COGS, feasible price, gross margin, actual contribution, natural consumption cadence, repeat potential, stock/MOQ and product suitability for the target market. For health-related categories, differentiate with actual ingredient form, standardized amount, origin, testing and usage rather than unverified treatment promises. No unapproved products in the launch queue.

### Offers to test (not locked pricing)
- Existing normal storefront: conventional one-time and subscription options.
- Acquisition PDP: strongly feature subscription benefits and a prominent 1/2/3 or 1/3/5 pack offer ladder; make choice explicit and visible.
- Dedicated acquisition checkout: one configurable page for offer selection, consent, express payment and manual payment; show exact full prices, renewal schedule and quantity near every purchase action.
- Duration-based routine: 30/60/90 days, with optional 150-day tier when unit economics support it. Show actual per-day cost; renew on a matching cadence. A first-order multi-pack is not the same as three successful monthly payments.
- Acquisition incentives: introductory subscription price, multi-pack discount, free shipping threshold and optional digital bonus. Compare first-order and renewal margins separately. The one-time purchase route remains accessible and clear; no silent opt-in.

Existing Ritora pricing is a starting point to audit, not a decision to change it: prior plan 28-day subscription 1 pack €32.99 → €37.99, 2 packs €49.99 → €69.99, 3 packs €67.99 → €99.99, with free shipping. Verify live configuration and compare a duration-aligned refill model before launch. The ordinary storefront and new acquisition funnel may have independent versioned offers without conflicting totals at checkout.

## 11. Ebooks and retention value
Save the educational PDF link in the registry. The source PDF could not be retrieved here, so no claims about its content beyond its filename. Study it in Claude when accessible; create original, product-specific guides instead of copying its text or medical promises.

Use digital guides as genuinely useful bonuses: Relax evening routine, daily habit tracker, Metabolism routine and food/activity journal, or a guide to supplement labels and ingredient testing. Deploy as a PDP bonus, optional lead capture incentive, post-purchase delivery and lifecycle education. Test offer with versus without the bonus; do not inflate its stated value with a fictitious reference price. Track opt-in, conversion, engagement, support contact, renewals and contribution. Keep marketing email consent distinct from order communications.

Lifecycle in Klaviyo / existing customer system: welcome and education, browse/cart abandonment, order confirmation and digital guide, onboarding/usage reminders, shipping updates, replenishment reminders, clear pre-renewal notice, failed-payment recovery, skip/pause/cancel self-service, optional save offer, winback and cross-sell when relevant. Retention should reflect customers choosing to continue, not difficulty canceling. Track involuntary churn and payment failures separately from voluntary cancellations. Ensure recurring events and consent flow across commerce backends without duplicates.

## 12. Acquisition economics and measurement
Target 50 new paid subscribers/day = 1,500 in a 30-day month, before churn. If subscription take rate is 50%, that requires 100 new customer orders/day; at 25%, it requires 200. Track all-new-customer CAC, cost per newly acquired subscriber and contribution of the full acquisition cohort; never divide spend by unrelated renewals. Distinguish subscriber count, active subscriptions, billed MRR, normalized MRR, cash collected and realized net contribution.

Illustrative 30-day acquisition budget: 50 subscribers/day at subscriber CAC €25/€35/€50 = €1,250/€1,750/€2,500 per day (or €37,500/€52,500/€75,000 per 30 days). These are scenario inputs, not approved budgets or forecasts. Mixed one-time/subscription cohorts also generate contribution, so assign costs consistently.

Model for a monthly subscriber cohort: expected 90-day contribution before acquisition = first-order contribution + probability of successful first renewal × renewal contribution + probability of successful second renewal × renewal contribution, when both renewals fall in 90 days. Subtract CAC. Use unconditional cohort renewal probabilities (or multiply conditional survival rates); include refunds, discounts, VAT/taxes, COGS, fulfillment, shipping, processor fees, disputes and support costs. Include inventory prepayment, settlement delays and reserves in cash runway. Example only: €18 first-order contribution, €25 per renewal, 70% first renewal, 70% second conditional on first gives €47.75 expected contribution before CAC. At €35 CAC, expected 90-day contribution €12.75, before fixed costs. At 50%/50%, break-even CAC falls to €36.75. A 90-day multi-pack may have no renewal in that window; model on its actual billing calendar.

Do not assume 0.8–1.0 first-order ROAS is profitable because US DR operators report it. Compute allowable CAC and first-order ROAS from observed cohort results and working-capital constraints. Use early creative metrics (CPM, outbound CTR/CPC, LPV, cost per ATC, checkout completion, video hook/hold) to diagnose; use mature new-customer and subscriber contribution to scale. Reuse the ongoing TuttiBear backtest methodology, but calibrate Ritora separately by market, funnel, format and offer.

## 13. Creative intelligence and funnel experiments
Import reference links and authorized exports into existing Factory research, not a new tool. Read StefanBrain playbooks from the repository; inventory what actually exists before changing it. For each Healthletic, Purely Nutrient and Resilia reference, capture product, market, ad ID, publisher identity, first/last observed date, format, transcript, hook, persona, angle, proof type, offer, CTA, destination, checkout variant and source. Mark unknowns. Ad longevity and volume are prioritization signals, not evidence of profitable ads.

Build initial 30–100 distinct creatives across both existing products and ES/FR localization, balancing native feed ads, clinical-style statics, visual explainer, authentic UGC, demos, routine stories and video. Test real concept diversity, not 100 cosmetic copies. Produce local-market copy and correct packaging. Reuse 4:5 and 9:16 assets on one ad, and group test ad sets by product and angle where useful. Keep budget approval and activation separate from production. Build variants rapidly from demonstrated signals. No rigid quota per format or angle; allocate according to actual evidence.

Test sequence: normal PDP → standard checkout (control); acquisition PDP → standard checkout; acquisition PDP → dedicated checkout; angle-specific pre-sell → acquisition PDP or checkout. Then isolate bundle and subscription offers, hero/copy, ebook and payment UX. Hold price, geography, creative and device mix comparable where possible; use persistent experiment IDs and avoid multiple changes that make interpretation impossible. Track gross conversion and AOV separately from net contribution, subscription take, renewal and refund/dispute outcomes. Do not classify observed mobile-only routing as confirmed A/B testing.

## 14. Medusa and payment implementation brief
Use a separate VPS deployment (API/server + worker, PostgreSQL, Redis as required by the selected Medusa version, TLS, backups and observability). Keep Cloudflare for edge routing/CDN and existing Astro frontend. Start with a test environment and isolated credentials. A shared multi-brand design should include brand, region/currency, sales channel, stock ownership, merchant account, offer version, order ID namespace and customer consent records. Assess actual multi-tenant isolation rather than assuming a sales channel provides it.

Commerce contract: PIM owns product master data; Medusa owns new carts, offers, orders and checkout; select one source of truth for stock and fulfillment with DAT OS/Shopify; existing Shopify/Appstle subscribers remain on legacy billing during the pilot. Order sync only after confirmed payment, using idempotent external IDs, reconciliation, refund and cancellation mapping. No duplicate charges, double shipment or duplicate attribution. Build subscription module or integrate a proven billing provider; Medusa is not assumed to ship a ready-made replacement for Appstle.

Payment: evaluate Stripe/PayPal and a processor-agnostic orchestration option such as Primer; verify merchant eligibility, recurring wallets, local ES/FR methods, settlement/fees, off-session consent and token portability. Use hosted fields/provider vaults; never store raw PAN/CVV. Express payment must display the same offer and consent as manual checkout. Processor redundancy is for resilience and authorized routing, not evasion of account restrictions. Evaluate UK/HK/PT structure and merchant-of-record, tax, inventory, contracting and processor onboarding separately with professionals; no legal-entity move is implied by installing Medusa. Avoid assuming zero payment fees; model savings from removing platform/app fees against actual processing, engineering and hosting costs.

Checkout acceptance tests: mobile and desktop, both locales, one-time and subscription, bundle change, introductory and recurring total, express wallet eligibility, 3DS, failed payment, idempotent webhook replay, tax/shipping, inventory decrement, paid order in fulfillment, cancellation/refund, renewal, skip/pause, customer account, consent record, analytics deduplication. Use sandbox credentials and mock orders. Live test or real charge requires explicit authorization.

## 15. Claude execution brief — parallel work, one coordinator
Use the existing Ritora/datsites/CreativeFactory/DAT Commerce repositories, not a replacement platform. First inspect the current routes, data model, design assets, StefanBrain and existing plans; reconcile ownership to avoid conflicting edits. Record decisions and source references in repo Markdown. Work in parallel with small mergeable changes, one integration owner, tests and a short daily report. The initial sprint should deliver a functioning prototype and launch-ready materials where possible, not a promise of fully migrated commerce.

| Stream | First deliverable | Definition of done |
|---|---|---|
| Brand & positioning | Three design directions; keep/rename evaluation; product architecture | Recommend one direction, show desktop/mobile PDP and packaging evolution, maintain actual product identity |
| Research & creative | Competitor funnel/offer matrix, StefanBrain synthesis, ES/FR creative plan | Source-linked references, original concepts, 30–100 planned executions and first budget-sized wave ready for review |
| Storefront & offers | Reusable acquisition PDP, buy box and dedicated checkout UX | Working mobile/desktop layouts, real catalog data, visible recurring terms, configurable 1/2/3 or 1/3/5 offers; no hardcoded pricing drift |
| Medusa & integration | Isolated Medusa VPS prototype and payment sandbox | End-to-end test order, fulfillment sync, idempotent events, no live-store disruption; document billing implementation gaps |
| Retention & digital products | Original guide outline, Klaviyo flows, subscription portal plan | Event mapping, customer choice and cancellation, renewal and dunning flow drafts; test before activation |
| Analytics & economics | Funnel and cohort dashboard + scenario model | Track checkout, CAC, subscriber CAC, net contribution, 30/60/90-day realized results, renewals, churn, cash and spend; quantify missing data |

**Order of work:** start independent streams immediately; decide positioning and offers while checkout and infrastructure are prototyped; integrate the first two products and localizations; test full journeys; prepare first ads; launch only after actual payments, fulfillment, inventory and tracking are validated and owner approves spend. Do not wait on a perfect CMS, a new ERP, a complete brand rename or a full Shopify migration. Keep existing ads and store operational. Prioritize progress over repeated strategy decks and arbitrary gates.

**Current blockers/unknowns:** no Medusa deployment or repository edit was performed by this document update; competitor checkout device gating, actual renewal transactions and private ad performance are unverified; ebook content and AdLibrarySpy data still need retrieval; payment provider onboarding, token migration rights, live product price and cohort contribution need confirmation. The document is a research and implementation handoff, not a completed build.
