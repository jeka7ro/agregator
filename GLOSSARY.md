# GetApp.FooD — Domain Glossary (`GLOSSARY.md`)

Shared operational and architectural vocabulary for **Antigravity** and **Paperclip**. Read this before touching dispatch, courier webhooks, live monitoring, Syrve/iiko sync, or menu audit code.

## Network & Kitchens
- **Active Store (`restaurants` row, `is_active = true`)**: A brand storefront listed on delivery platforms (currently **49 active stores** across **26 live Syrve kitchens**; zero duplicate active names).
- **Kitchen / Syrve Org (`iiko_restaurant_id`)**: A physical kitchen in Syrve EU (`25` orgs under main API key + `1` `Smash Me Cluj` org). Multiple brands can share one kitchen (e.g. `Poki-Woki Constanta` serves both `CONSTANTA (Poki Woki)` and `CONSTANTA (Crunch)`; `Smash Me Constanta` is permanently closed).
- **Unconfigured Channel (`*_url = null`)**: A platform where a store legitimately does not operate (`BALOTESTI` has no Bolt, `TULCEA` has no Wolt, `CONSTANTA (Crunch)` has no Glovo). Must render as `—`, never as `Lipsă`/`STOP`/`error`, and scanners must skip it.

## Orders, Channels & Fulfillment
- **Bon (`order_number`)**: Short local ticket number issued per Syrve kitchen (e.g. `#28180`). **Never globally unique** — Cluj, București, and Craiova regularly issue the same `#bon` in the same hour. Exact joins must use Syrve UUID (`order_id`); any fallback by `#bon` must match **city + platform compatibility + time window (`-15..+90m`)**.
- **In-Restaurant Order (`kiosk` / `casierie` / `POS`)**: Customer picks up locally; **no courier exists**. Must never enter `waiting_courier`, `courier_wait_minutes`, or `delivery_minutes`.
- **Aggregator Order (`glovo`, `wolt`, `bolt`)**: Delivery marketplace order.
- **Wolt Drive on Glovo**: Legitimate fulfillment where a `glovo` self-delivery or `own_delivery` order is dispatched via **Wolt Drive** (`Curier Wolt`, `track.wolt.com`, `deliveryFee ~19.36 RON`). Compatible with `wolt`, `glovo`, `own_delivery` — **never** with `bolt`. Conversely, `Curier Glovo` is compatible **only** with `glovo`; `Curier Bolt` **only** with `bolt`.
- **Partner Carrier Row (`wh_YYYY-MM-DD_*`, `isPartnerMetaOnly: true`, `total_amount = 0`)**: Lightweight Supabase `platform_sales` row persisting courier webhook timestamps/AWB across serverless containers. Excluded from order counts, revenue, and Executive Summary. If written without a matched order row, flagged `cityUnverified: true` so it never fakes a city.
- **Pre-Order**: Order where `whenPrinted > whenCreated + 15m` or `completeBefore > whenCreated + 105m`. Kitchen & lead time are measured from `whenPrinted`, not creation time.

## Live Monitoring & STOP Detection
- **Real STOP (`stop_events`)**: An unexpected store closure during working hours, opened **only after 2 consecutive non-available scans (`2–16 min`)** (`checks=2`), strictly inside the safe window and excluding scheduled hours messages (`Deschide la`, `Open until`, `Closing at`, etc.).
- **Safe Working Window**: Default `11:10 – 20:45 RO` (Bolt cuts off orders 10–20m before `21:00–21:15` close). Stores with later openings define explicit `working_hours` (e.g. `SIBIU` `{ start: "11:30", end: "21:05" }` → `11:40 – 20:45 RO`).
- **Dual Scanner Runtime**: Both Railway (`workers/src/index.js`) and Netlify (`netlify/functions/monitor-cron.js`) invoke the shared module `lib/live-platform-checkers.js`. Both require `SUPABASE_SERVICE_KEY` (RLS blocks `anon` reads on `monitoring_checks`).

## Data Integrity & Privacy
- **Zero-Fake / Zero-Mock Invariant**: Never invent synthetic timings (`charCodeAt %`, `|| 16`), default KPI fallbacks (`|| 14.5`), or placeholder dish descriptions. Missing timings stay `0` in API and `—` in UI.
- **Brand Photo Isolation**: `P_` / `PW_` / Roll Master / Poki Woki / Love Sushi dishes must never receive Smash Me / Crunch `/7601594/` photos, and vice versa; fees/packaging (`ambalaj`, `SGR`, `service fee`) receive no food photo.
- **GDPR PII Masking**: Customer names and phones are masked by default for **all roles** across Dispatch, Modals, Maps, and Customers; click-to-reveal (`Eye`) is strictly **Admin-only**.
