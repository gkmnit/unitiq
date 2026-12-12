# UnitIQ: notes for Claude Code

UnitIQ is a working app (not a prototype) for the Stripe x The Product Folks hackathon.
It costs each AI company's usage, tells Stripe what to bill, and decides what to warn, credit,
suggest or change. The owner is a product manager who does not code: explain changes in plain
words, give exact commands, and keep everything working.

## Rules that must not change
- No AI model makes or writes any money decision. Pricing is arithmetic in `lib/pricing.js`; all
  text is fixed templates.
- No customer, company, user or usage data in code. It lives in `data/unitiq.db` (SQLite via
  Node's built-in `node:sqlite`). Demo data lives in `seed/demo-data.json` and is loaded by `setup.js`.
- No npm dependencies. Node 22.13+ only. Use built-in modules.
- Stripe test mode only. `lib/stripe/client.js` refuses live keys.
- Never stop a paying customer's work. Only their own cap, the free tier or fraud can pause work.
- Price rises wait for the company's notice period (at least 30 days) and happen at a renewal.
- Customers never see a company's AI cost, profit or internal log (`forCustomer` in `server.js`).
- UI copy: short, plain, phone-friendly, no em or en dashes.

## How it fits together
- `server.js`: HTTP server, logins (cookie sessions), all routes. Roles: admin, company, customer.
- `lib/engine.js`: Stripe set-up per company (meters per item, prices per plan item, coupon),
  test clocks (3 customers each, all of a company's clocks kept at the same time), usage
  ingestion and the simulator, snapshots and decisions, actions (credits, schedules, upgrades,
  suggestions), automatic rules, Price a unit, plan test, provider invoice check, reconcile,
  UnitIQ's own fee, Stripe events.
- `lib/pricing.js`: `costOf` (rate card per resource kind and tier), `planBill`, `decide`, `priceUnit`.
- `lib/stripe/client.js`: one `call()`; `STRIPE_MODE=mock` routes to `lib/stripe/mock.js`, a
  pretend Stripe with the same request and response shapes, persisted in `data/mock-stripe.json`.
- `lib/stripe/mock.js` also serves pretend Checkout, portal and invoice pages under `/stripe-mock/`.
- `public/`: single-page app (vanilla JS), hash routes, phone-first CSS.
- Prices: every Stripe price UnitIQ creates is recorded in the `prices` table, and each
  customer's `price_ids` says which ones they pay. Someone who joined before a price change keeps
  the older price (and is costed, projected and reconciled at it) until moved at a renewal.
- Industry library: `seed/industries.json` (made by a generator outside the app) holds one company
  template per usage-priced idea in the organisers' lists; `/api/admin/library/:slug` creates one.
  Companies show as `industry · name` (the `label`).
- Question a line: `questions` table. Customers question usage lines on their billing page;
  finance credits or explains; open questions are credited in full before the period closes
  (`creditOpenQuestions`, called next to `bestPlanCheck`). `trustRules()` lists the hard rules
  with live evidence on the Safety page.
- Messages: `lib/notify.js`. `mail()` stores an email (inbox), sends it by EMAIL_MODE (file, resend,
  off) and emits `message.sent`; `notice()` stores a team notice and emits `notice.<kind>`. Events
  go to the company's webhook (signed `UnitIQ-Signature`) and are readable at /api/v1/events.
  The bell reads /api/bell. `check-stripe.js` tests a sandbox key read-only.
- Two modes, separate data: practice (STRIPE_MODE=mock, data/unitiq.db) and real Stripe test mode
  (STRIPE_MODE=sandbox, data/stripe-sandbox.db). Launchers: `1 START PRACTICE MODE.cmd`,
  `2 START REAL STRIPE.cmd` (checks the key, opens Notepad on .env if missing, builds the demo once).
- Email: EMAIL_MODE file | smtp (`lib/smtp.js`, no packages: Mailpit, Gmail, Brevo) | resend | off.
- Guided scenarios on the login page come from `seed/scenarios.json`.
- `companies.simulate`: 1 plays simulated usage when the test clock moves (demo companies);
  0 means the clock only moves time and usage comes from the usage API (a real company).

## Commands
- `node setup.js --fresh --yes` with `MG_ADMIN_PASSWORD` and `MG_DEMO_PASSWORD` set: rebuild demo data.
- `node server.js`: run on http://localhost:4242
- `node test/run.js`: 144 end-to-end checks; `node test/industries.js`: all 39 library companies played and reconciled against the pretend Stripe with a temporary database.
  Run it after every change. It must say ALL PASSED.

## Switching to the real Stripe sandbox
Set `STRIPE_MODE=sandbox` and `STRIPE_SECRET_KEY=sk_test_...` in `.env`, then `node setup.js --fresh`.
If a real Stripe call fails, the error message is Stripe's own; fix the request in `lib/engine.js`
and add the same behaviour to `lib/stripe/mock.js` so tests stay true to Stripe.
Known differences to watch on first real run: subscription schedule phase rules, meter event
timestamps relative to test clocks, billing alert filters, and invoice line shapes
(`pricing.price_details.price` vs `price.id`, both handled).
