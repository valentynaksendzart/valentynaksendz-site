# Valentyna Ksendz Art

Website for artist Valentyna Ksendz: original paintings, limited-edition prints, worldwide shipping.

Static site, no build step: everything is in `index.html`. Hosted on GitHub Pages for now; Cloudflare Pages with the custom domain later.

Draft status: paintings, prices, texts and photos are placeholders. Items marked GUESS/TBC on the page need the artist's confirmation.

## Admin panel («Кабинет Валентины»)

`/admin/` is a simple Russian-language panel where Valentyna adds paintings, uploads photos and sees stats. It runs on Cloudflare Pages:

| Piece | Where |
|---|---|
| Painting data | Cloudflare D1 database `valentyna-art` (`migrations/`) |
| Photos | Cloudflare R2 bucket `valentyna-art-photos`; the browser uploads the original plus a 2400 px and an 800 px WebP copy |
| API | Pages Functions in `functions/` (shared code in `lib/`) |
| Login | Cloudflare Access (Zero Trust Free), one-time code by email, protecting `/admin*` and `/api/admin*`; every admin request also re-checks the Access token and the `ADMIN_EMAILS` secret |

Public endpoints: `GET /api/paintings` (everything except drafts, in the same shape as `WORKS` in `index.html`) and `GET /img/p/...` (web copies of photos). Originals are only downloadable from the admin API.

Setup on Cloudflare (once):
1. Create the D1 database `valentyna-art`, put its id in `wrangler.toml`. Tables are created automatically on first request (`lib/schema.js`).
2. Create the R2 bucket `valentyna-art-photos`.
3. Create a Pages project from this repo (build command empty, output directory `.`).
4. Zero Trust: add the One-time PIN login method, then a self-hosted Access application for `<domain>/admin` and `<domain>/api/admin` allowing only the owner emails. Put the team domain and the application AUD tag in `wrangler.toml`, and the emails in the `ADMIN_EMAILS` secret of the Pages project.

Local development:

```sh
npx wrangler d1 migrations apply valentyna-art --local
npx wrangler pages dev --binding DEV_NO_AUTH=1   # login is skipped only on localhost
```

### Products and SKUs

Greeting cards live in the `products` table (D1), one row per card, linked to a painting
(`painting_id`). Prices are stored in pence (`price_p`); `stock` is how many were printed and
`sold` how many are gone. SKUs: originals `VK-O-0001`, prints `VK-O-0001-PP` / `-PC`,
cards `VK-C-0001` (number = database id). `GET /api/paintings` returns each painting's
`sku` and its on-sale `cards`, so a checkout can be added later on top of these SKUs.

### Diptychs and triptychs

One artwork painted across 2-4 separate canvases is one painting row with `panels` > 1.
`width_cm` / `height_cm` are the size of ONE canvas and `gap_cm` is the recommended space between
canvases on the wall (5 cm if empty). The first photo is the whole picture with the canvases butted
together; the site cuts it into panels itself (Photos tab, 3D, On a wall, gallery). It is sold and
shipped as one set with one price and one SKU. Add `?demo=diptych` to any page address to see a
placeholder diptych.

### "See it on your own wall" (AR on phones)

On a painting page, phones get a big **See it on your own wall** button (with three short steps before the camera opens).
The model is a true-size box per canvas (size, stretcher depth, diptych gap from the admin panel), the photo on the front,
painted edges and a plain linen back, hung flat on a wall. Code: `ar.js` (no libraries).

- iPhone / iPad: the browser builds a USDZ when the button is tapped and opens Apple Quick Look (fixed real size).
- Android: Scene Viewer opens `GET /ar/<painting>.glb`, made on the fly by `functions/ar/[file].js` from a JPEG copy of the
  main photo (`ar` copy). The admin panel makes that copy on upload, and once for older paintings when they are opened in the admin.
- Add `?ar=ios` or `?ar=android` to the address to see the button on a computer.

### Online payments (Stripe Connect)

`POST /api/checkout` (`functions/api/checkout.js`) makes a pending order in D1 (`orders`, migration 0007) and a Stripe
Checkout Session as a **direct charge on the artist's connected account** (`Stripe-Account` header), with
`application_fee_amount` = 3% of the product price only (never delivery). Worldwide delivery address and phone are
collected by Stripe; delivery price per zone comes from `SHIPPING` in `lib/shop.js` (**placeholder numbers, TBC**).
One original = one buyer: while someone is on the payment page the painting is held 31 minutes.
`POST /api/stripe/webhook` (`functions/api/stripe/webhook.js`) marks the order paid and the painting sold (same fields as the
admin button «Отметить как продано»), counts cards / card sets as sold, and on `charge.refunded` refunds the platform's 3%
(`refund application fee`, pro rata). Paid orders appear in the admin home («Заказы с сайта»).

Cloudflare Pages secrets (never in the repo): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_ACCOUNT_ID`.
Without them the Buy button shows "payment is being set up". While the key is `sk_test_...`, paying works only when the
site is opened with `?checkout=test`, so nobody can "buy" a real painting with a test card.
Stripe webhook: Developers > Webhooks > add endpoint `https://<domain>/api/stripe/webhook`, **Listen to: events on Connected accounts**,
events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
`checkout.session.expired`, `charge.refunded`.

### Apple Pay / Google Pay button (Stripe Express Checkout Element)

Under «Buy the original» a painting page shows a «Buy with Apple Pay» / «Buy with Google Pay» button on devices that have
one. The wallet sheet collects email, phone and delivery address; delivery is priced per country from the same `ZONES` /
`SHIPPING` in `lib/shop.js`; the buyer pays without leaving the site. `functions/api/express.js` makes the same pending
order (`reserveOrder`, hold 15 min) and a PaymentIntent as a **direct charge on the connected account** with the same 3%
`application_fee_amount`; the webhook marks it paid on `payment_intent.succeeded` (also listen to
`payment_intent.payment_failed` and `payment_intent.canceled`). Stripe.js is loaded only on devices with a wallet, and only
when the Buy button comes near the screen. `walletButton: false` in `site.config.js` hides it.

Extra Cloudflare variable: `STRIPE_PUBLISHABLE_KEY` (the **platform's** `pk_test_...` / `pk_live_...`, must match the
secret key's mode). The site registers its own domain as a payment method domain on the connected account the first time
the button is needed (Stripe allows this only through the API for direct charges); each address (pages.dev, the real
domain, `www.`) gets its own entry. Same `?checkout=test` gate as the Buy button while keys are test keys.
