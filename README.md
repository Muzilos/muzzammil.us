# muzzammil.us

This is the static source for the personal site and artwork gallery.

## Artwork catalog

The homepage carousel, paintings, prints, inquiries, and checkout read the D1 artwork database. Public clients use `/api/artworks`; `/static/artworks.json` remains a database-backed compatibility endpoint. The repository JSON is retained only as the initial migration seed and is excluded from deployment. Each artwork document has:

- `file`: the filename shared by `paintings/-/` and `paintings/-compressed/`
- `title`: the displayed artwork title
- `description`: optional; displayed in the artwork detail dialog when provided
- `price`: the price in cents, or `0` for not for sale
- `featured`: optional; set to `true` to include it in the homepage carousel
- `listed`: optional; set to `false` to hide it from both the gallery and carousel

Every available artwork with a numeric price has a purchase button. The Cloudflare Pages Function validates the artwork and opens its existing Stripe Payment Link. Each original's link permits one completed purchase. Prices and quantities live in Stripe; browser-supplied prices are ignored.

The public gallery can be filtered by collection or tag. Visitors can sort by gallery order, collection, title, or price. Collection and tag choices come from the listed catalog.

Pixel snowfall runs across public pages, with larger flakes, a denser distribution, and a slightly faster fall. It respects reduced-motion settings, pauses in background tabs, and never blocks page controls. Snow accumulation is capped at 16 pixels and melts by one pixel every two minutes, including while a page is open. Saved drift older than 30 minutes is discarded. Recent accumulation carries between pages and synchronizes across tabs.

The homepage carousel and artwork preview dialogs use square corners, pure-black image stages, crisp borders, and square navigation controls. Dialog status labels, sharing, and purchase controls follow the same treatment; the existing artwork framing, image fitting, swipes, and keyboard controls remain available.

## Artwork database and administration

The **Announcement** tab in `/admin/` controls the banner on Home, Art, About, and the legacy Services page. Enter a message, add an optional link, and choose a background color. The preview uses the same automatic text contrast as the public banner. Enable **Show the announcement banner** and save to publish it. Clearing the checkbox hides the banner and keeps its settings for reuse. Migration `0006_site_announcement.sql` starts each environment with the banner hidden.

Production and staging have separate Cloudflare D1 databases bound as `ARTWORKS_DB`. Each artwork is a JSON document with a stable filename, gallery position, revision, and update timestamp. Prior documents are retained by a database history trigger. D1 was chosen for atomic saves, OTP replay prevention, and revision checks while keeping the existing flexible document format. Public reads fail closed when the database is unavailable; they never silently serve the old seed.

Sign in at `/admin/`, then choose **Edit live gallery** or **Edit homepage**. These open the actual site with `?edit=1`. Authenticated visitors can also choose **Edit this page** on Home or Art. Click a piece to edit its details in a side panel with a page preview. **Save artwork** publishes details immediately; **Discard and close** restores the saved details. Hidden artworks are marked in gallery edit mode and remain excluded from visitor pages.

Drag an artwork's handle to arrange it with a mouse, touch, or pen; **Move earlier/later** buttons provide keyboard and touch alternatives. On Home, the thumbnail strip controls the carousel sequence. Gallery order and featured order are independent. Moves are drafts until **Save order**; **Undo move**, **Discard order**, and **Preview site** support review. Unsaved changes trigger a navigation warning. A revision conflict preserves your draft and asks you to reload. An expired session offers sign-in in a separate tab so a draft can be retried.

Orders live in revisioned D1 catalog metadata, with prior layouts retained in `catalog_layout_history`. One conditional SQL statement checks the order revision and current artwork membership before saving. All artwork IDs must appear exactly once (including hidden entries for gallery order); newly featured artworks append to the featured sequence. Reordering never changes artwork records, prices, Stripe IDs, inventory, or Payment Links. Metadata edits preserve payment fields; visitors, print size selectors, and original checkout read the same database catalog. Purchase controls are inactive while editing; **Preview site** restores them for checks. Existing hosted Stripe product labels are managed through the Stripe workflow.

The four main navigation buttons stay in one horizontal row at every width. Padding and gaps shrink first on compact screens; labels stay at 16px down to a 240px viewport. Only narrower views reduce the type after horizontal padding reaches zero. The navigation sticks to the top, beneath the private editor toolbar when it is visible.

`/admin/` edits existing artwork titles, descriptions, dimensions, medium, hosted image paths, collection, tags, visibility, featured status, and gallery/featured order through the live editor. Changes appear immediately without a deployment. Export catalog backup downloads all current documents. In **Artworks → Original sale**, set the USD price and sale status, then choose **Save price and status**. Use 0 for not for sale or Inquire for a price on request. The sale editor publishes to the gallery and Stripe together. Price changes for available originals use a single-purchase Stripe link at the new amount. Sold, reserved, unavailable, and unpriced originals have their existing direct checkout closed. A completed Stripe purchase blocks reopening the original. The dashboard shows pending sale updates and lets the owner retry a partially completed save. Images must already exist under `/paintings/`; this release does not upload or delete files, create artworks, or change other pages' text. Hiding an artwork removes it from public catalog reads and blocks new original checkout requests, but does not deactivate a previously shared direct Stripe Payment Link.

If open Stripe sessions block a sale update, the form shows their count and offers **Cancel open checkouts and save**. This expires open sessions for the original, including sessions from earlier Payment Links for the same piece. Stripe handles print checkout independently. A completed checkout blocks a replacement offer, including when payment is still processing.

Artwork checkout uses Stripe Payment Links. Stripe keeps abandoned sessions open until they expire, and the sale editor checks that status directly with Stripe. The site has no webhook handler that updates the gallery when an original is purchased or a session expires.

Authentication accepts a current six-digit TOTP code from any browser (30-second periods, one adjacent period allowed for clock drift). The TOTP seed is encrypted in D1 using AES-GCM with `ADMIN_ENCRYPTION_KEY`, which is held in Pages secrets and a private local recovery copy. Each code is consumed atomically and cannot log in twice, including from different browsers. Sessions expire after one hour, use a hashed opaque token in D1 and a Secure, HttpOnly, SameSite=Strict host cookie, and are revoked on logout. Writes require a matching Origin and JSON content type. Existing sessions and the existing authenticator remain valid when removing browser pairing.

OTP attempts are admitted atomically with a maximum of **5 per IP and 10 across the account in 15 minutes**. Windows begin at the first attempt, so crossing a clock boundary cannot reset a quota. Blocked IP retries do not spend the account quota; counters remain capped and HTTP 429 includes the remaining `Retry-After` delay. Login and initial setup have separate limits. Initial setup also requires an unexpired one-hour owner bootstrap token, which is consumed after confirmation. Browser pairing is no longer required; historical pairing tables are unused and the former pairing endpoints return HTTP 410.

Provision an environment after its migration and seed, then deploy it so Pages loads the secret:

```sh
npm run admin:configure -- --environment staging
./publish staging
npm run admin:configure -- --environment production
./publish prod
```

The command writes a one-time enrollment URL to a permission-restricted `.admin/enroll-ENVIRONMENT-TIMESTAMP.txt` file and a private encryption-key recovery copy in `.admin/`. These files are ignored by Git and excluded from deployment. Open the link privately, add the displayed setup key to your authenticator as a time-based account (or use its authenticator deep link), and confirm its current code. Delete the enrollment link file after use. Never share the link or setup key. Routine login is at `/admin/` from any browser, using a fresh code from the same authenticator. Browser cookies retain only the one-hour login session; no device pairing cookie or link is needed. Old pairing links lead to the regular login form. If a code was just used for setup or another sign-in, wait for the next code before using it again.

If initial setup expires, rerun configuration to issue a fresh enrollment link. If the authenticator is lost, the Cloudflare account owner can run the same command with `--reset`, then redeploy; this revokes existing sessions and resets authenticator enrollment. There is no public recovery bypass.

Database initialization and backup:

```sh
npx wrangler d1 migrations apply muzzammil-artworks-production --remote
npm run catalog:seed -- --database muzzammil-artworks-production --remote
npm run catalog:export -- --database muzzammil-artworks-production --remote --output /tmp/artworks-backup.json
```

For staging, use `muzzammil-artworks-staging` and add `--env preview` to the Wrangler migration command; the catalog scripts select the correct environment automatically. Seed inserts only missing records and never overwrites current edits. Do not reseed to restore deleted records without review. Use Cloudflare D1 Time Travel or the history table for recovery. Back up the database before direct administrative SQL changes. A deployment replaces code and assets, preserving D1 content.

`GET /api/artworks` returns the listed public catalog. Authenticated `GET /api/admin/artworks` includes hidden entries and revisions. `PATCH /api/admin/artworks` accepts `{file, revision, changes}` and rejects stale updates with HTTP 409; `PATCH /api/admin/order` accepts `{scope, revision, files}` for gallery or featured sequence changes; payment fields and arbitrary document keys are rejected. `PATCH /api/admin/artwork-sale` accepts `{file, revision, price, status, cancelOpenCheckouts?}` and uses the revisioned sale workflow in migration `0007_artwork_sale_updates.sql`. Pass `cancelOpenCheckouts: true` to expire open sessions as part of saving. Otherwise, sessions that block a sale update return HTTP 409 with code `open_checkouts`. Artwork sale writes are available in production because both environments share live Stripe credentials. `POST /api/admin/login`, `/setup`, and `/logout` manage access. OTP consumption and session creation commit in a single transaction. The browser verifies cookies were retained before showing a successful sign-in, while `GET /api/admin/session` checks the cookie. Auth responses use `no-store`; `/admin/` has a restrictive content security policy, frame blocking, and no-referrer headers.

Run `npm test` for RFC TOTP vectors, replay/concurrency checks, enrollment controls, session expiry, cross-origin rejection, throttling, revision conflicts, history preservation, public catalog updates, and existing checkout/inquiry checks.

## Monetization

### Invoice dashboard

Sign in at `/admin/?section=invoices` with the existing authenticator, or choose **Invoices** beside **Artworks**. Enter work performed, fractional hours, and an hourly USD rate (default $50), with optional client name and email. The form previews the total, and **Create invoice** generates a neutral reference, a private website payment link, and a downloadable Stripe PDF. Creation does not email an invoice or charge the client. The history shows totals and balances, supports copying links and downloading PDFs, and checks current Stripe statuses when requested. Older records load in pages of 50.

New invoices live in D1's `service_invoices` table. Only authenticated admin sessions can list or create them, and JSON writes require the same Origin. Private tokens are hashed for public lookup and encrypted with the existing `ADMIN_ENCRYPTION_KEY` for owner link recovery. Recipient emails never enter public invoice responses. A private link can display the client name when one was supplied. Server validation computes cents from decimal hours and rate, rejects unsupported price/Stripe fields, and validates each finalized invoice's identity, currency, and amount.

Creation persists its steps, uses a database lease and Stripe idempotency keys, and lets **Finish creating invoice** resume an interrupted attempt without creating another invoice. Unfinished attempts older than 23 hours require manual Stripe review before retrying, avoiding reuse after Stripe's idempotency retention. No invoice voiding, deleting, refunds, or manual paid-state overrides are exposed by this dashboard. Original artwork sales use the separate Artworks sale editor.

Apply migration `0005_service_invoices.sql` before deploying the invoice dashboard. `node scripts/import-invoices.mjs --environment production` (or `staging`) imports the two original invoices with encrypted tokens from the private local copies, reads their actual Stripe balances, and preserves existing database records. The staging migration/import were verified before production. Database backups are kept privately in `.admin/pre-invoices-ENVIRONMENT.sql`. The current Stripe statement descriptor is `MUZZAMMIL.US`, shortened prefix `MUZZAMMIL`, and public website `muzzammil.us`.

### Private computer support invoices

`/invoice/` displays the invoice selected by its full private link. New invoices are selected from D1 by token hash; the server-only registry in `lib/invoice-records.js` keeps the two original links compatible. Each token selects only its own Stripe invoice and fixed service details. Existing invoice `MM-0D35BE1A` remains $200 for four hours of virus removal and general computer assistance. Invoice `MM-28098570` is $175 for 3.5 hours of computer cleanup and antivirus installation. Both use the approved $50 hourly rate. The browser renders the verified hours, rate, line amount, total, and remaining balance dynamically, so one invoice cannot inherit the other's amounts.

The two original private tokens and full links remain in `.admin/invoices/`, in `SUP-20261119-001.json` and `SUP-20261125-CLEANUP.json`; dashboard-generated tokens are stored encrypted in D1. The token stays in the URL fragment and is sent to `GET /api/invoice` in a bearer header; legacy links use SHA-256 hashes in the server bundle and new links use SHA-256 hashes in D1. Invoice pages and responses are uncached, excluded from indexing, and use a no-referrer policy. Share each bearer link only with its intended recipient. There is no public invoice list, and invoice links are absent from navigation and the sitemap.

Stripe is the source of truth for balances and payment status. The API checks the selected invoice's ID, reference, amount, currency, and status before returning a summary, hosted payment link, or PDF link. Both invoices support cards and Cash App Pay. PayPal is unavailable on this Stripe account; Zelle and Venmo need verified owner payment details before being offered. Offsite payments must be verified by the owner and recorded against the correct invoice in Stripe. Visitors cannot mark themselves paid.

Both pages use **Muzzammil Mehdi Business Consultancy, LLC.**, square corners, a black background, and white body text. The heading link, contact links, and paid status retain green accents, and the payment control has a gold outline. Invoice numbers are neutral references that match the website, Stripe checkout, and PDF. The original finalized invoice `H5POWPDP-0001` was replaced with explicit owner approval and is void; its replacement's original private website link is preserved.

No recipient name or email was supplied for the two original invoices. Each invoice has a dedicated Stripe Customer with only an internal description. Automatic advancement is disabled; creation neither charges a saved method nor sends email. Stripe's `charge_automatically` collection type is used because `send_invoice` requires an email, but the recipient initiates payment on the hosted page. `node scripts/create-support-invoice.mjs` and `node scripts/create-cleanup-invoice.mjs` resume their respective invoices using persisted IDs and idempotency keys. The fractional-hour service is one $175 Stripe line explicitly labeled “3.5 hours at $50/hour”; the website displays the hours directly. Current PDFs are `production/invoices/MM-0D35BE1A.pdf` and `production/invoices/MM-28098570.pdf`, excluded from publication with all other `production/` files.

Production and staging share the approved live Stripe catalog. Checkout returns to `https://muzzammil.us/success.html`. Each environment has its own inquiry counters and records its source in Stripe metadata.

- `/`: the artwork carousel, with the Home | Art | About | Merch navbar.
- `/merch/`: the 2027 pocket planner at $17.00 USD each, including tax, plus shipping. Buyers choose the quantity, destination, and shipping method before opening Stripe Checkout.
- `/bookings/` and `/studio-hours/` redirect permanently to `/merch/` for existing links. Hourly offers are removed from the public pages; historical Stripe records remain available for existing purchases.
- `/prints/?artwork=…`: a print size selector and one purchase button. US shipping is included; Stripe collects a US shipping address.
- Legacy `/inquire/?artwork=…&offer=print` links redirect to the print size selector. Prints buttons always use print checkout rather than the inquiry form. To sync one artwork's offers without changing other artworks, run `npm run stripe:sync -- --database muzzammil-artworks-production --remote --artwork imported/god-her-warm-light.jpg`.
- `/inquire/`: a free inquiry form. Artwork inquiry links include the selected piece. Email and Phone appear side by side; at least one must be provided, and both are allowed. The server stores the name, provided contact details, and full message in a Stripe Customer record with `inquiry=true` metadata. A honeypot, bounded request bodies, retry protection, and an environment-specific KV binding limit spam. Email remains available as a fallback.
- `/about/`: biography, project links, inquiry form link, and email. `/services/` remains a working copy for old links.
- Previous `/approaches/` links return to the homepage. The comparison layouts and toolbar have been removed.

Every listed artwork has a Prints button beside the original's purchase or inquiry button, on its card and in its detail dialog. Sold and reserved originals still offer prints. Multiple sizes open the size picker; a single size opens Stripe directly. Each `printOptions` record contains the approved amount and its Stripe product, price, and Payment Link IDs. Every available print uses Small $30, Medium $50, and Large $75. Listed originals with purchase prices range from $100 to $1,250. The six 5 × 8 in studies are $225 each, 18 × 24 in oils are $650, and the 36 × 36 in Head paintings are $950. City Street and Insanity are $1,150 and $1,250. The December 2026 repricing retained each artwork page and used replacement single-purchase Stripe links for 22 originals. Retired links point buyers to their artwork page for current checkout. Vacuuming, It's getting cold, Snake, and Candle are reserved. Two Trees is sold. Former “(print)” listings, A strange invention, Study of a GoFundMe campaign, and Extinction button show Unavailable for the original, with print purchases still offered. Their titles omit “(print)” and original prices. Existing shared artwork links are preserved.

The supplied keys belong to **Syed Mehdi / smm321@gmail.com**, account `acct_1TdOdAJfRoNnQ3sF`. Both environments use the supplied **live** Stripe key: payments are real. The public key is not needed for hosted checkout, and the secret key is stored only in server-side Pages secrets. `.env` is ignored and never enters the deployment assets.

Payments and inquiries are managed in this account's Stripe Dashboard. Purchased hours are recorded on the product, Checkout Session, and payment metadata. Scheduling and recording used hours are manual; no automatic credit balance or scheduling calendar is advertised. Print shipping and other fulfillment are manual. Every inquiry is saved in Stripe Customers and emailed to `smm321@gmail.com`, with the visitor as Reply-To when an email is provided. Phone-only inquiries are supported; the phone number is stored in Stripe and included in the notification. The message includes the artwork, inquiry text, and a link to the Stripe customer. Staging messages have a `[Staging]` subject prefix. Email failures preserve the Stripe record and can be retried without creating another customer. Stripe receipts depend on the account's receipt settings. No subscriptions or recurring charges are created.

`/success.html` checks the Checkout Session server-side before showing payment received. It never treats a redirect or a query flag as proof of payment, and the API returns no customer email or shipping address.

To synchronize Stripe records after editing the database catalog, run `npm run stripe:sync -- --database muzzammil-artworks-production --remote` with the account key in `.env`. The script reads D1 and updates only payment fields, preserving concurrent admin content edits. It requires an explicit database or `--snapshot` for intentional work on the local migration seed. It reuses products, prices, and links by stable artwork references, uses idempotency keys, and writes only public IDs and purchase URLs. Existing staging links are promoted in place to production; exhausted or deactivated original links are retained so synchronization cannot sell the same original twice. The current catalog contains 72 print products / 216 size options and 42 available originals. Synchronization deactivates obsolete artwork Payment Links, including reserved and unavailable originals, while preserving Stripe products, prices, and purchase history. It refuses to reissue an original that has already sold or whose links are all withdrawn. Historical hourly pack records remain in `static/hourly-packs.json`; synchronization and the public shop no longer offer them. Run `npm test` to verify payment validation, confirmation states, and inquiry handling.

The staging build adds an `X-Robots-Tag: noindex, nofollow` header. Production omits that header and removes the staging-only robots meta tag from its public pages.

Production publishes `/robots.txt` and `/sitemap.xml` for passive search discovery. The sitemap lists the home, artwork gallery, about, merch, and inquiry pages; these pages have search descriptions and canonical URLs. The legacy Services page identifies About as its canonical version. Staging publishes a disallow-all robots file and no sitemap. These changes do not submit inquiries, send messages, or demonstrate that a search engine has indexed a page.

## Planner preorders

The merch page offers the 2027 pocket planner for **$17.00 USD per planner**, including tax. Buyers select a shipping country, set a quantity from 1 to 24, and choose a shipping method when there is more than one option. The page shows the item subtotal, shipping charge, and estimated total. Stripe receives the selected quantity and shipping method at the server-calculated rate. Stripe collects the full delivery address and calculates any applicable shipping tax.

Single domestic orders offer untracked USPS First-Class flat mail for $3.00 or tracked USPS Ground Advantage for $9.00. First-Class flats require a flexible, uniformly thick mailer. Domestic orders of two or more ship as tracked parcels, priced at the top USPS retail zone based on a budget of 8 packed ounces per planner. International orders use the published USPS First-Class Package International rates for the destination and packed weight, with up to eight planners per parcel. Use an international mailer at least 6 × 4 inches. Stripe collects the delivery details and any applicable shipping tax. Fulfillment is manual, and customers are notified when their preorder is ready to ship.

The owner supplied `2027 Pocket Planner.pdf` in the project root. The unchanged 52-page source is served internally at `static/planner/pocket-planner-2027.pdf` for PDF.js; the merch page has no PDF download/open link. The reader shows all 52 individual pages in PDF order, from front cover to back cover. Every page is shown in full, including all margins, at 324 × 512.64 PDF points. The initial JPEG cover is generated from the new PDF’s first page with the same full-page framing. The page-turn animation, keyboard arrows, clicks, swipes, reduced-motion behavior and retry button remain available. The full cover is available without JavaScript.

`node scripts/sync-planner.mjs` reuses the existing planner product and creates or reuses its $17 tax-inclusive one-time Stripe price. The script saves the verified price ID in `static/planner.json`. The `/api/planner-order` Pages Function creates a Stripe Checkout Session with the selected quantity and server-calculated shipping charge. Checkout collects an address in the selected country. Stripe uses the account’s existing automatic tax settings.

Planner orders record `kind=planner`, `preorder=true`, fulfillment type, and environment on Checkout Sessions and payments. The success URL uses the existing server-verified payment confirmation. The previous `/api/planner-checkout` endpoint returns HTTP 410.

## Previous merchandise concepts

Other merchandise remains withdrawn. `POST /api/merch-checkout` still returns HTTP 410, including for previous shopping bags. The public `static/merch.json` remains empty when built. Old shop scripts, styles, and all `static/merch/` previews are excluded from publishing. Standalone artwork prints remain available. Full stationery masters and withdrawn source backups stay in `production/`, excluded from deployment. The local tee concept page is preserved at `production/tees/shop-concept.html`; its six mockups and printing brief also stay local.

The owner also prohibited cold email and all outreach on their behalf. `sales/preferences.json` records this instruction; the prepared outreach batch is cancelled and must not be sent. No outreach was sent.

## Cloudflare deployment

The site, static artwork assets, and Stripe Checkout API deploy together as one Cloudflare Pages project named `muzzammil-us`. AWS and S3 are not used.

Install the pinned deployment tool and authenticate once:

```sh
npm install
npx wrangler login
```

Create the Pages project the first time, selecting `main` as its production branch:

```sh
npx wrangler pages project create muzzammil-us
```

Configure Stripe secrets under **Workers & Pages → muzzammil-us → Settings → Variables and Secrets**. Production and staging currently use the supplied live key by request. For an isolated test checkout, use a test key and generate matching test-mode products and links rather than mixing modes:

```text
Production: STRIPE_SECRET_KEY=sk_live_...
Preview:    STRIPE_SECRET_KEY=<the configured account key>
```

`wrangler.toml` binds `INQUIRY_LIMITS` to `muzzammil-production-inquiry-limits` in production and `muzzammil-staging-inquiry-limits` in preview. `SITE_ENVIRONMENT` identifies the deployment. Keeping these bindings in the deployment configuration prevents direct uploads from dropping them. These namespaces hold hashed rate-limit counters and retry status with Stripe customer and email message IDs, without plaintext inquiry details.

The private `muzzammil-inquiry-email` Worker is connected to Pages through `INQUIRY_EMAIL`. It can send only to the verified owner address, from `inquiries@notify.muzzammil.us`; it has no public endpoint and uses Cloudflare’s native email binding. The `notify.muzzammil.us` sending subdomain is configured in Cloudflare Email Sending. Deploy changes to that Worker before publishing Pages:

```sh
npm run deploy:email
```

Deploy production or staging:

```sh
./publish prod
./publish staging
```

The production command deploys branch `main` to `muzzammil.us`. The staging command deploys branch `staging` to `staging.muzzammil.us`. Add `--dry-run` to either command to assemble and validate its assets without uploading them. If a future experiment adds a `.staging-only` marker, production deployment is blocked until that work is approved.

Publish commands, including dry runs, share a lock for the full build and upload. A second command waits until the first finishes so it cannot remove assets from an upload in progress.

### Custom domains

After the `muzzammil.us` zone is active on Cloudflare:

1. In the Pages project, open **Custom domains** and add `muzzammil.us`.
2. Add `staging.muzzammil.us` there as well.
3. In Cloudflare DNS, edit the proxied `staging` CNAME target to `staging.muzzammil-us.pages.dev`, so the domain follows the staging branch rather than production.
4. Confirm both domains have active certificates before removing the old AWS records or resources.

Cloudflare must associate each custom domain with the Pages project; creating DNS records alone is insufficient.
