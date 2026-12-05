import{n as x}from"./storefront-client.BF_yOc6q.js";function yt(t,e){return{amount:((Math.round(Number(t.amount)*100)+Math.round(Number(e.amount)*100))/100).toFixed(2),currencyCode:t.currencyCode}}function mt(t,e){return{amount:(Math.round(Number(t.amount)*100)*Math.max(0,Math.floor(e))/100).toFixed(2),currencyCode:t.currencyCode}}function gt(t,e){const r=Math.max(1,Math.floor(e)),n=Math.round(Number(t.amount)*100)/r;return{amount:(Math.round(n)/100).toFixed(2),currencyCode:t.currencyCode}}function pt(t,e){return{amount:(Math.max(0,Math.round(Number(t.amount)*100)-Math.round(Number(e.amount)*100))/100).toFixed(2),currencyCode:t.currencyCode}}function bt(t){return Math.round(Number(t.amount)*100)}function It(t,e="en"){const r=Number(t.amount);if(!Number.isFinite(r))return`${t.amount} ${t.currencyCode}`;try{return new Intl.NumberFormat(e,{style:"currency",currency:t.currencyCode,currencyDisplay:"narrowSymbol"}).format(r)}catch{return`${t.amount} ${t.currencyCode}`}}const w=t=>({amount:"0.00",currencyCode:t}),_=`
  fragment CartFields on Cart {
    id
    checkoutUrl
    totalQuantity
    buyerIdentity {
      countryCode
    }
    attributes {
      key
      value
    }
    discountCodes {
      code
      applicable
    }
    cost {
      subtotalAmount {
        amount
        currencyCode
      }
      totalAmount {
        amount
        currencyCode
      }
    }
    lines(first: 100) {
      nodes {
        id
        quantity
        attributes {
          key
          value
        }
        cost {
          totalAmount {
            amount
            currencyCode
          }
        }
        sellingPlanAllocation {
          sellingPlan {
            id
            name
          }
        }
        merchandise {
          ... on ProductVariant {
            id
            title
            availableForSale
            image {
              url
              altText
            }
            price {
              amount
              currencyCode
            }
            compareAtPrice {
              amount
              currencyCode
            }
            product {
              id
              title
              handle
            }
          }
        }
      }
    }
  }
`;function k(t,e){return t?{amount:t.amount,currencyCode:t.currencyCode}:w(e)}function O(t){return!!t&&typeof t.id=="string"}function P(t,e){if(!O(t.merchandise))return null;const r=t.merchandise,n={variantId:r.id,productId:r.product?.id??null,productTitle:r.product?.title??r.title??"",variantTitle:r.title&&r.title!=="Default Title"?r.title:null,productHandle:r.product?.handle??null,imageUrl:r.image?.url??null,imageAlt:r.image?.altText??r.product?.title??null,unitPrice:k(r.price,e),unitCompareAtPrice:r.compareAtPrice?k(r.compareAtPrice,e):null,availableForSale:r.availableForSale!==!1},a=t.sellingPlanAllocation?.sellingPlan??null,o={};for(const c of t.attributes??[])c.key&&c.value!=null&&(o[c.key]=c.value);return{id:t.id,quantity:t.quantity,merchandise:n,sellingPlanId:a?.id??null,sellingPlanName:a?.name??null,lineTotal:k(t.cost?.totalAmount,e),isSubscription:!!a?.id,attributes:o}}function f(t){const e=t.cost?.subtotalAmount?.currencyCode??t.cost?.totalAmount?.currencyCode??"EUR",r=(t.lines?.nodes??[]).map(o=>P(o,e)).filter(o=>o!==null),n={};for(const o of t.attributes??[])o.key&&o.value!=null&&(n[o.key]=o.value);const a=(t.discountCodes??[]).filter(o=>typeof o.code=="string"&&o.code.length>0).map(o=>({code:o.code,applicable:o.applicable===!0}));return{id:t.id,checkoutUrl:t.checkoutUrl,lines:r,totalQuantity:t.totalQuantity??r.reduce((o,c)=>o+c.quantity,0),subtotal:k(t.cost?.subtotalAmount,e),total:k(t.cost?.totalAmount,e),currencyCode:e,buyerCountryCode:t.buyerIdentity?.countryCode??null,attributes:n,discountCodes:a}}const g="CART_GONE";class d extends Error{code;field;constructor(e,r={}){super(e),this.name="CartUserError",this.code=r.code??null,this.field=r.field??null}}function p(t){if(!t||t.length===0)return null;const e=t[0];return new d(e.message,{code:e.code??null,field:e.field??null})}function C(t){return`${t}
${_}`}function S(t){const e={merchandiseId:t.merchandiseId,quantity:Math.max(1,Math.floor(t.quantity||1))};return t.sellingPlanId&&(e.sellingPlanId=t.sellingPlanId),t.attributes&&(e.attributes=Object.entries(t.attributes).map(([r,n])=>({key:r,value:n}))),e}function y(t){return{country:t?.country?t.country.toUpperCase():null,language:t?.language?t.language.toUpperCase():null}}const F=C(`
  mutation CartCreate($input: CartInput!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartCreate(input: $input) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);async function N(t,e={},r={}){const n={};e.lines?.length&&(n.lines=e.lines.map(S)),e.buyerIdentity?.countryCode&&(n.buyerIdentity={countryCode:e.buyerIdentity.countryCode}),e.attributes&&Object.keys(e.attributes).length>0&&(n.attributes=Object.entries(e.attributes).map(([c,i])=>({key:c,value:i})));const a=await t.request(F,{input:n,...y(r)}),o=p(a.cartCreate.userErrors);if(o)throw o;if(!a.cartCreate.cart)throw new d("cartCreate returned no cart");return f(a.cartCreate.cart)}const q=C(`
  query CartFetch($id: ID!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cart(id: $id) { ...CartFields }
  }
`);async function j(t,e,r={}){const n=await t.request(q,{id:e,...y(r)});return n.cart?f(n.cart):null}const B=C(`
  mutation CartLinesAdd($cartId: ID!, $lines: [CartLineInput!]!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartLinesAdd(cartId: $cartId, lines: $lines) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);async function z(t,e,r,n={}){const a=await t.request(B,{cartId:e,lines:r.map(S),...y(n)}),o=p(a.cartLinesAdd.userErrors);if(o)throw o;if(!a.cartLinesAdd.cart)throw new d("cartLinesAdd returned no cart",{code:g});return f(a.cartLinesAdd.cart)}const G=C(`
  mutation CartLinesUpdate($cartId: ID!, $lines: [CartLineUpdateInput!]!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartLinesUpdate(cartId: $cartId, lines: $lines) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);async function H(t,e,r,n={}){const a=r.map(i=>{const s={id:i.lineId,quantity:Math.max(0,Math.floor(i.quantity))};return i.sellingPlanId!==void 0&&(s.sellingPlanId=i.sellingPlanId),i.attributes!==void 0&&(s.attributes=Object.entries(i.attributes).map(([h,l])=>({key:h,value:l}))),s}),o=await t.request(G,{cartId:e,lines:a,...y(n)}),c=p(o.cartLinesUpdate.userErrors);if(c)throw c;if(!o.cartLinesUpdate.cart)throw new d("cartLinesUpdate returned no cart",{code:g});return f(o.cartLinesUpdate.cart)}const Y=C(`
  mutation CartLinesRemove($cartId: ID!, $lineIds: [ID!]!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartLinesRemove(cartId: $cartId, lineIds: $lineIds) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);async function Q(t,e,r,n={}){const a=await t.request(Y,{cartId:e,lineIds:r,...y(n)}),o=p(a.cartLinesRemove.userErrors);if(o)throw o;if(!a.cartLinesRemove.cart)throw new d("cartLinesRemove returned no cart",{code:g});return f(a.cartLinesRemove.cart)}const V=C(`
  mutation CartAttributesUpdate($cartId: ID!, $attributes: [AttributeInput!]!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartAttributesUpdate(cartId: $cartId, attributes: $attributes) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);async function D(t,e,r,n={}){const a=Object.entries(r).map(([i,s])=>({key:i,value:s})),o=await t.request(V,{cartId:e,attributes:a,...y(n)}),c=p(o.cartAttributesUpdate.userErrors);if(c)throw c;if(!o.cartAttributesUpdate.cart)throw new d("cartAttributesUpdate returned no cart",{code:g});return f(o.cartAttributesUpdate.cart)}const W=C(`
  mutation CartDiscountCodesUpdate($cartId: ID!, $discountCodes: [String!]!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartDiscountCodesUpdate(cartId: $cartId, discountCodes: $discountCodes) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);function X(t,e){const r=[],n=new Set;for(const a of[...t,...e]){const o=(typeof a=="string"?a:a?.code??"").trim();if(!o)continue;const c=o.toUpperCase();n.has(c)||(n.add(c),r.push(o))}return r}async function K(t,e,r,n={}){const a=await t.request(W,{cartId:e,discountCodes:r,...y(n)}),o=p(a.cartDiscountCodesUpdate.userErrors);if(o)throw o;if(!a.cartDiscountCodesUpdate.cart)throw new d("cartDiscountCodesUpdate returned no cart",{code:g});return f(a.cartDiscountCodesUpdate.cart)}const Z=C(`
  mutation CartBuyerIdentityUpdate($cartId: ID!, $buyerIdentity: CartBuyerIdentityInput!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    cartBuyerIdentityUpdate(cartId: $cartId, buyerIdentity: $buyerIdentity) {
      cart { ...CartFields }
      userErrors { field message code }
    }
  }
`);async function J(t,e,r,n={}){const a=await t.request(Z,{cartId:e,buyerIdentity:{countryCode:r.countryCode},...y(n)}),o=p(a.cartBuyerIdentityUpdate.userErrors);if(o)throw o;if(!a.cartBuyerIdentityUpdate.cart)throw new d("cartBuyerIdentityUpdate returned no cart",{code:g});return f(a.cartBuyerIdentityUpdate.cart)}const m="tb_cart_id",tt=3600*24*30;function v(t){return typeof t=="string"&&t.startsWith("gid://shopify/Cart/")}function et(t,e=tt){const r=typeof location<"u"&&location.protocol==="https:"?"; Secure":"";return`${m}=${encodeURIComponent(t)}; Path=/; Max-Age=${e}; SameSite=Lax${r}`}function rt(){return`${m}=; Path=/; Max-Age=0; SameSite=Lax`}function nt(t){if(!t)return null;for(const e of t.split(";")){const r=e.indexOf("=");if(!(r<0||e.slice(0,r).trim()!==m))try{return decodeURIComponent(e.slice(r+1).trim())}catch{return null}}return null}function R(){try{return typeof localStorage<"u"?localStorage:null}catch{return null}}function L(t){const e=R();if(e)try{t(e)}catch{}}function b(){const t=R();let e=null;try{e=t?.getItem(m)??null}catch{e=null}if(v(e))return e;const r=typeof document<"u"?nt(document.cookie):null;return v(r)?(L(n=>n.setItem(m,r)),r):null}function ot(t){v(t)&&(L(e=>e.setItem(m,t)),typeof document<"u"&&(document.cookie=et(t)))}function at(){L(t=>t.removeItem(m)),typeof document<"u"&&(document.cookie=rt())}const ct=255,it=1e3,T=/[\u0000-\u001F\u007F]/g;function ut(t){if(!t)return null;const e=t.indexOf("attributes");if(e<0)return null;const r=t[e+1];return r===void 0||!/^\d+$/.test(r)?null:Number(r)}function st(t,e){const r=ut(e),n={};return Object.entries(t).forEach(([a,o],c)=>{if(c===r)return;const i=String(a??"").replace(T,"").trim(),s=String(o??"").replace(T,"").trim();!i||!s||i.length>ct||s.length>it||(n[i]=s)}),n}function lt(t){return t==="myshopify.com"||t.endsWith(".myshopify.com")}function dt(t,e){if(!t||typeof t!="string")return null;let r;try{r=new URL(t)}catch{return null}if(r.protocol!=="https:")return null;const n=r.hostname.toLowerCase(),a=x(e.shopDomain??""),o=x(e.checkoutDomain??"");if(lt(n)||a!==""&&n===a||o!==""&&n===o)return r.toString();const i=o||a;return i?(r.protocol="https:",r.hostname=i,r.port="",r.toString()):null}const M=/^[a-z]{2}-[a-z]{2}$/;function ht(t,e){if(!t||typeof t!="string")return t??null;const r=(e.language??"").trim().toLowerCase(),n=(e.country??"").trim().toLowerCase();if(!/^[a-z]{2}$/.test(r)||!/^[a-z]{2}$/.test(n))return t;const a=`${r}-${n}`;let o;try{o=new URL(t)}catch{return t}const c=o.pathname.split("/").filter(u=>u.length>0);if(c.length===0||!c.some(u=>u==="checkouts"||u==="checkout"||u==="cart"))return t;let s=!1;if(M.test(c[0]))c[0]!==a&&(c[0]=a,s=!0);else{const u=c.length-1;u>0&&M.test(c[u])&&c[u]!==a&&(c[u]=a,s=!0)}const h=`${r}-${n.toUpperCase()}`;let l=o.search;const A=/([?&])locale=[^&]*/;if(A.test(l)){const u=l.replace(A,`$1locale=${h}`);u!==l&&(l=u,s=!0)}else l=l?`${l}&locale=${h}`:`?locale=${h}`,s=!0;return s?`${o.origin}/${c.join("/")}${l}${o.hash}`:t}function $t(t,e){if(!t||typeof t!="string")return t??null;let r;try{r=new URL(t)}catch{return t}if(r.protocol!=="https:"||!r.pathname.split("/").filter(u=>u.length>0).some(u=>u==="checkouts"||u==="checkout"||u==="cart"))return t;const a=t.indexOf("#"),o=a>=0?t.slice(0,a):t,c=a>=0?t.slice(a):"",i=o.indexOf("?"),s=i>=0?o.slice(i+1):"",h=new Set(s.split("&").filter(Boolean).map(u=>{const U=u.split("=")[0];try{return decodeURIComponent(U)}catch{return U}})),l=[];for(const[u,U]of Object.entries(e)){const E=(U??"").trim();!E||h.has(u)||(h.add(u),l.push(`${encodeURIComponent(u)}=${encodeURIComponent(E)}`))}if(l.length===0)return t;const A=i<0?"?":s.length===0||o.endsWith("&")?"":"&";return`${o}${A}${l.join("&")}${c}`}function ft(t,e){return new Promise((r,n)=>{let a=!1;const o=setTimeout(()=>{a||(a=!0,r(null))},e);t.then(c=>{a||(a=!0,clearTimeout(o),r(c))},c=>{a||(a=!0,clearTimeout(o),n(c))})})}class kt{id="shopify-storefront";client;resolveCreateContext;shopDomain;checkoutDomain;resolveContext;resolveCheckoutAttributes;checkoutAttributeTimeoutMs;decorateCheckoutUrl;cartId;constructor(e){this.client=e.client,this.resolveCreateContext=e.resolveCreateContext??(()=>({})),this.shopDomain=e.shopDomain,this.checkoutDomain=e.checkoutDomain??null,this.resolveContext=e.resolveContext??(()=>({})),this.resolveCheckoutAttributes=e.resolveCheckoutAttributes??(()=>({})),this.checkoutAttributeTimeoutMs=e.checkoutAttributeTimeoutMs??2500,this.decorateCheckoutUrl=e.decorateCheckoutUrl??null,this.cartId=b()}async load(){const e=this.cartId??b();if(!e)return null;const r=await j(this.client,e,this.resolveContext());return r?(this.cartId=r.id,this.guardCheckout(await this.syncBuyerMarket(r))):(this.forgetCart(),null)}async add(e){const r=this.cartId??b();if(r)try{const o=await z(this.client,r,e,this.resolveContext());return this.rememberCart(o.id),this.guardCheckout(o)}catch(o){if(!$(o))throw o;this.forgetCart()}const n=this.resolveCreateContext(),a=await N(this.client,{lines:e,buyerIdentity:n.buyerIdentity,attributes:n.attributes},this.resolveContext());return this.rememberCart(a.id),this.guardCheckout(a)}async update(e){const r=this.requireCartId();try{const n=await H(this.client,r,e,this.resolveContext());return this.rememberCart(n.id),this.guardCheckout(n)}catch(n){throw $(n)&&this.forgetCart(),n}}async remove(e){const r=this.requireCartId();try{const n=await Q(this.client,r,e,this.resolveContext());return this.rememberCart(n.id),this.guardCheckout(n)}catch(n){throw $(n)&&this.forgetCart(),n}}async updateAttributes(e){const r=this.cartId??b();if(!r||Object.keys(e).length===0)return null;try{const n=await D(this.client,r,e,this.resolveContext());return this.rememberCart(n.id),this.guardCheckout(n)}catch(n){throw $(n)&&this.forgetCart(),n}}async applyDiscountCodes(e,r={}){const n=this.cartId??b();if(!n)return null;try{let a=e;if(!r.replace){const c=await this.load();a=X(c?.discountCodes??[],e)}const o=await K(this.client,n,a,this.resolveContext());return this.rememberCart(o.id),this.guardCheckout(o)}catch(a){throw $(a)&&this.forgetCart(),a}}async checkoutUrl(){return this.decorate(await this.rawCheckoutUrl())}decorate(e){if(!e||!this.decorateCheckoutUrl)return e;try{return this.decorateCheckoutUrl(e)||e}catch{return e}}async rawCheckoutUrl(){const e=await this.load();if(!e?.id)return e?.checkoutUrl??null;const r=this.resolveCheckoutAttributes();if(Object.keys(r).length>0){const n=await this.writeCheckoutAttributes(e.id,r);if(n?.checkoutUrl)return n.checkoutUrl}return e.checkoutUrl}async writeCheckoutAttributes(e,r){let n=r;const a=()=>D(this.client,e,n,this.resolveContext());for(let o=0;o<2;o++)try{const c=await ft(a(),this.checkoutAttributeTimeoutMs);return c?(this.rememberCart(c.id),I("ok",Object.keys(r).length),this.guardCheckout(c)):(I("timeout",Object.keys(r).length),null)}catch(c){if($(c))return this.forgetCart(),I("cart-gone",Object.keys(r).length),null;if(o===0){if(c instanceof d){const i=st(n,c.field);if(Object.keys(i).length===0)return I("error",Object.keys(r).length),null;I("sanitised",Object.keys(i).length),n=i}continue}return I("error",Object.keys(r).length),null}return null}guardCheckout(e){const r=dt(e.checkoutUrl,{shopDomain:this.shopDomain,checkoutDomain:this.checkoutDomain}),n=this.resolveContext(),a=ht(r,{language:n.language,country:n.country});return a===e.checkoutUrl?e:{...e,checkoutUrl:a}}requireCartId(){const e=this.cartId??b();if(!e)throw new Error("No active cart — nothing to update or remove.");return this.cartId=e,e}rememberCart(e){e&&(this.cartId=e,ot(e))}forgetCart(){this.cartId=null,at()}async syncBuyerMarket(e){const r=this.resolveCreateContext().buyerIdentity?.countryCode??null;if(!r||!e.id||e.buyerCountryCode===r)return e;try{const n=await J(this.client,e.id,{countryCode:r},this.resolveContext());return this.rememberCart(n.id),n}catch{return e}}}function I(t,e){try{if(typeof console>"u")return;const r=`[cart] attribution write ${t} (${e} attrs)`;t==="ok"?console.debug?.(r):console.warn?.(r)}catch{}}function $(t){if(t instanceof d&&t.code===g)return!0;const e=t instanceof Error?t.message.toLowerCase():"";return e.includes("does not exist")||e.includes("not found")||e.includes("invalid id")}export{kt as S,w as Z,yt as a,bt as b,ht as c,gt as d,$t as e,It as f,mt as m,b as r,pt as s};
