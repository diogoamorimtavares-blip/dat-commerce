/*
 * DAT public catalogue live sync.
 *
 * The Astro build remains the complete static/SEO render and owns ALL layout,
 * typography and component structure. This runtime layer may only refresh
 * mutable text values from DS-OS; it must never rebuild or replace UI blocks.
 *
 * Public-safe only: name, flavour, pack/MOQ and formula values. Never a
 * price, cost, margin, supplier or internal provenance.
 *
 * NO PRICES (founder commercial restructuring 2026-11-19 — registration-first
 * B2B): Private Label unit prices are shown only to approved B2B accounts on
 * the dat.supply Portal. This script NEVER writes a price into the page, even
 * if a feed response still carries `asLowAs` / price fields, and it tolerates
 * the feed no longer carrying them at all. Any leftover
 * `[data-live-field="price"]` node from an older cached render is hidden.
 *
 * MOQ is only ever RAISED by the live feed, never lowered below the static
 * render: the build carries the current floor (gummies 2,500), and a stale or
 * not-yet-updated feed must not put a retired lower minimum back on the page.
 */
(() => {
  'use strict'

  const pathname = window.location.pathname
  if (!pathname.includes('/private-label/')) return

  const market = /^\/us\/en(?:\/|$)/i.test(pathname) || /datsupply\.us$/i.test(location.hostname)
    ? 'US'
    : 'EU'
  const qty = (value) => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? `${n.toLocaleString('en-US')} units` : null
  }
  // First integer in a rendered MOQ string ("2,500 units" → 2500), or null.
  const renderedUnits = (text) => {
    const m = /(\d[\d,]*)/.exec(String(text || ''))
    if (!m) return null
    const n = Number(m[1].replace(/,/g, ''))
    return Number.isFinite(n) && n > 0 ? n : null
  }
  // A live MOQ may replace the static one only when it is not LOWER.
  const moqMayReplace = (staticText, liveValue) => {
    const live = Number(liveValue)
    if (!Number.isFinite(live) || live <= 0) return false
    const current = renderedUnits(staticText)
    return current == null || live >= current
  }
  // Hide any price node an older cached render still carries.
  function hideStalePriceNodes(root) {
    for (const el of root.querySelectorAll('[data-live-field="price"]')) {
      el.textContent = ''
      el.hidden = true
    }
  }
  const textEquals = (root, needle) => [...root.querySelectorAll('*')]
    .find((el) => el.children.length === 0 && el.textContent.trim().toLowerCase() === needle.toLowerCase())
  const safeJson = async (url) => {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      if (!res.ok) return null
      const body = await res.json()
      return body && body.ok ? body : null
    } catch {
      return null
    }
  }

  // Fail-safe for the mutable-pricing card feed specifically (2026-09-10),
  // used by hydrateCards() only — NOT the PDP's single-product fetch, which
  // is unchanged. Reproduced live: a catalogue card renders the CORRECT
  // price/MOQ on first paint (a freshly deployed Astro SSR build), then
  // flips to the OLD, wrong values once /api/public/catalog/products
  // resolves — a stale edge-cached response overwriting a newer, correct
  // render. The endpoint's own Cache-Control is now `no-store`, so a
  // compliant response carries no `Age` header; a non-trivial `Age` means
  // some cache served this from a stored copy instead of computing it live.
  // "Runtime hydration must never make a correct card worse than what Astro
  // already rendered" — so an untrustworthy response is treated exactly like
  // a failed fetch: return null, and every caller already leaves the SSR
  // card untouched on null (see hydrateCards()).
  const MAX_TRUSTED_AGE_S = 5
  const safeFreshJson = async (url) => {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      if (!res.ok) return null
      const age = Number(res.headers.get('Age'))
      if (Number.isFinite(age) && age > MAX_TRUSTED_AGE_S) return null
      const body = await res.json()
      return body && body.ok ? body : null
    } catch {
      return null
    }
  }

  function productSlugFromHref(href) {
    try {
      const url = new URL(href, location.origin)
      const parts = url.pathname.split('/').filter(Boolean)
      const privateLabel = parts.indexOf('private-label')
      if (privateLabel < 0 || parts.length < privateLabel + 3) return null
      const slug = parts[parts.length - 1]
      if (!slug || ['gummies', 'sachets', 'oral-strips', 'functional-jellies', 'liquid-drops', 'pet-supplements'].includes(slug)) return null
      return slug
    } catch {
      return null
    }
  }

  function currentProductSlug() {
    const parts = pathname.split('/').filter(Boolean)
    const i = parts.indexOf('private-label')
    if (i < 0 || parts.length < i + 3) return null
    const slug = parts[parts.length - 1]
    if (!slug || slug === 'private-label') return null
    return slug
  }

  // Text-only. The existing Astro node remains intact so its styling cannot
  // drift. In the PDP hero the numeric value lives in <b>; on cards the whole
  // line is plain text.
  function patchMinimumOrder(root, moq) {
    const value = qty(moq)
    if (!value) return

    for (const el of root.querySelectorAll('span,p')) {
      const text = el.textContent.replace(/\s+/g, ' ').trim()
      if (!/^minimum order\b/i.test(text)) continue

      const valueNode = el.querySelector('b')
      if (valueNode) {
        if (moqMayReplace(valueNode.textContent, moq)) valueNode.textContent = value
      } else if (el.children.length === 0) {
        if (moqMayReplace(text, moq)) el.textContent = `Minimum order ${value}`
      }
    }
  }

  // 2026-09-10 fix: `patchCard` used to hunt for "an anchor whose href
  // resolves to this slug" across the WHOLE card (`h2 a,h3 a,a`). Every
  // card also carries an invisible, `aria-hidden`, `position:absolute;
  // inset:0` whole-card PDP overlay anchor with the EXACT same href/slug as
  // the real name link, rendered BEFORE it in the DOM — so `.find()` always
  // matched the overlay first and wrote the live product name into it,
  // which (being full-bleed over the card) painted the name as unstyled
  // text floating over the image. ProductCard.astro / CategoryCatalogue's
  // `cardEl()` twin now stamp `data-live-field="name|price|moq"` directly
  // on the three exact nodes this function is allowed to touch (never the
  // overlay), so matching is now by attribute, not by "which anchor
  // resolves to this slug". The old href-walk survives ONLY as a fallback
  // for a page rendered before that markup shipped — restricted to `h3
  // a,h2 a` (never a bare `a`), so even the fallback can't hit the overlay.
  function patchCard(article, live) {
    if (!article || !live) return

    const nameEl =
      article.querySelector('[data-live-field="name"]') ||
      [...article.querySelectorAll('h3 a,h2 a')]
        .find((a) => productSlugFromHref(a.getAttribute('href') || '') === live.slug)
    if (nameEl && live.name) nameEl.textContent = live.name

    // No price is ever written (registration-first B2B, 2026-11-19).
    hideStalePriceNodes(article)

    const moqEl = article.querySelector('[data-live-field="moq"]')
    const moqValue = qty(live.pack?.moq)
    if (moqEl) {
      if (moqValue && moqMayReplace(moqEl.textContent, live.pack?.moq)) moqEl.textContent = moqValue
    } else {
      patchMinimumOrder(article, live.pack?.moq)
    }
  }

  function patchNamedFact(root, labelNames, value) {
    if (!value) return
    for (const dt of root.querySelectorAll('dt')) {
      if (!labelNames.includes(dt.textContent.trim().toLowerCase())) continue
      const dd = dt.parentElement?.querySelector('dd')
      if (dd) dd.textContent = String(value)
    }
  }

  function findFormulaTable() {
    const headings = [...document.querySelectorAll('h4')]
      .filter((el) => el.textContent.trim().toLowerCase() === 'active ingredients')
    for (const heading of headings) {
      const table = heading.parentElement?.querySelector('table')
      if (table) return table
    }
    return null
  }

  const normalizeFormulaName = (value) => String(value || '')
    .replace(/↗/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase()

  // IMPORTANT: never replace <tbody>/<tr>/<td>. The Astro component owns the
  // approved Formula layout (linked ingredient name, technical sub-line,
  // monospaced quantity, %NRV value + hairline bar). Live sync only patches
  // values inside matching existing rows. If the row set does not match, we
  // leave the static render untouched rather than changing the UI shape.
  function patchFormulaValues(live) {
    const liveRows = Array.isArray(live?.formula) ? live.formula.filter((line) => line?.name) : []
    if (!liveRows.length) return

    const table = findFormulaTable()
    const domRows = table ? [...table.querySelectorAll('tbody > tr')] : []
    if (!domRows.length) return

    const unused = new Set(liveRows.map((_, i) => i))

    for (const tr of domRows) {
      const cells = [...tr.querySelectorAll(':scope > td')]
      if (cells.length < 2) continue

      const primaryNameNode = cells[0].querySelector('a.text-base, span.text-base') || cells[0].querySelector('a,span')
      const domName = normalizeFormulaName(primaryNameNode?.textContent || cells[0].textContent)
      if (!domName) continue

      let matchIndex = -1
      for (const i of unused) {
        const liveName = normalizeFormulaName(liveRows[i].name)
        if (!liveName) continue
        if (liveName === domName || liveName.includes(domName) || domName.includes(liveName)) {
          matchIndex = i
          break
        }
      }
      if (matchIndex < 0) continue

      const line = liveRows[matchIndex]
      unused.delete(matchIndex)

      if (line.amount != null && line.unit) {
        const amount = Number(line.amount)
        if (Number.isFinite(amount)) {
          cells[1].textContent = `${amount.toLocaleString('en-US')} ${line.unit}`
        }
      }

      if (cells[2] && line.nrvPct != null) {
        const pct = Number(line.nrvPct)
        if (!Number.isFinite(pct)) continue

        const valueNode = cells[2].querySelector('.font-mono')
        if (valueNode) valueNode.textContent = `${pct.toLocaleString('en-US')}%`

        const bar = cells[2].querySelector('span[style*="width"]')
        if (bar) bar.style.width = `${Math.min(100, Math.max(0, pct))}%`
      }
    }
  }

  async function hydratePdp(slug) {
    const body = await safeJson(`/api/public/catalog/product?slug=${encodeURIComponent(slug)}&market=${market}`)
    const live = body?.product
    if (!live) return
    // A page that opted out (a custom-manufacturing product, founder P0
    // 2026-11-03) never takes the Portal's live name / MOQ.
    if (document.querySelector('[data-live-sync="off"]')) return

    const h1 = document.querySelector('main h1')
    if (h1 && live.name) h1.textContent = live.name

    hideStalePriceNodes(document)
    patchMinimumOrder(document, live.pack?.moq)
    patchNamedFact(document, ['flavour', 'flavor'], live.flavor)
    patchNamedFact(document, ['units per pack'], live.pack?.count && live.pack?.unitType ? `${live.pack.count} ${live.pack.unitType}` : null)
    patchFormulaValues(live)

    document.documentElement.dataset.liveProductSync = 'ok'
  }

  // Prefers the `data-product-slug` stamped on the card root (Astro's
  // <ProductCard> and its cardEl() client twin both set it); falls back to
  // scanning anchors for a `/private-label/.../<slug>/` href on a page
  // rendered before that markup shipped.
  function cardSlug(article) {
    if (article.dataset.productSlug) return article.dataset.productSlug
    for (const a of article.querySelectorAll('a[href]')) {
      const slug = productSlugFromHref(a.getAttribute('href'))
      if (slug) return slug
    }
    return null
  }

  async function hydrateCards() {
    const articles = [...document.querySelectorAll('article')]
    const slugs = new Set()
    for (const article of articles) {
      const slug = cardSlug(article)
      if (slug) slugs.add(slug)
    }
    if (!slugs.size) return

    const body = await safeFreshJson(`/api/public/catalog/products?market=${market}`)
    if (!body?.products) return
    const bySlug = new Map(body.products.map((p) => [p.slug, p]))
    for (const article of articles) {
      if (article.dataset.liveSync === 'off') continue
      const slug = cardSlug(article)
      if (slug && bySlug.has(slug)) patchCard(article, bySlug.get(slug))
    }
  }

  const slug = currentProductSlug()
  if (slug) hydratePdp(slug)
  hydrateCards()
  // Catalogue hubs ship only the first page of cards as full markup; the rest are
  // built on "Load more" (CategoryCatalogue.astro) and announce themselves here so
  // their name / MOQ are patched like every other card.
  document.addEventListener('dat:cards-added', () => {
    hydrateCards()
  })
})()
