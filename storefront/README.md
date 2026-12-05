Ritora storefront STAGING bundle (built from datsites stream/staging, PUBLIC_DR_CHECKOUT_TARGET=medusa).
worker.js = pre-bundled dr-lab worker; dist-dr-lab = static assets; run.sh = wrangler dev --local on 127.0.0.1:8788.
Caddy basic auth on 127.0.0.1:8789 -> tunnel host ritora-staging.datops.dev. See install.sh.
