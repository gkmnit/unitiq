// UnitIQ's engine: usage comes in, costs are worked out from the rate card, Stripe is told
// what to bill, and the rules decide what to warn, credit, suggest or change.
const db = require("./db");
const { stripe, sign, verifySignature, MODE } = require("./stripe/client");
const P = require("./pricing");
const N = require("./notify");
const crypto = require("crypto");

const DAY = 86400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = db.J;

// ---------- reading the database ----------
const company = (id) => { const c = db.get("select * from companies where id = ?", id); if (c) { c.stripe = J(c.stripe, {}); c.rules = { bestPlan: true, graceCredit: true, warnings: true, keepCheapest: true, creditOpenQuestions: true, ...J(c.rules, {}) }; } return c; };
const companyBySlug = (slug) => { const r = db.get("select id from companies where slug = ?", slug); return r ? company(r.id) : null; };
const customer = (id) => { const c = db.get("select * from customers where id = ?", id); if (c) { c.profile = J(c.profile, {}); c.pending = J(c.pending, null); c.warned = J(c.warned, []); c.suggested = J(c.suggested, null); } return c; };
const customerByStripe = (sid) => { const r = db.get("select id from customers where stripe_customer = ?", sid); return r ? customer(r.id) : null; };
const items = (cid) => db.all("select * from items where company_id = ? order by id", cid).map((i) => ({ ...i, recipe: J(i.recipe, {}) }));
const rates = (cid) => db.all("select * from rate_card where company_id = ? order by kind, tier", cid);
function plans(cid) {
  return db.all("select * from plans where company_id = ? order by sort, id", cid).map((p) => ({
    ...p,
    items: db.all(`select pi.*, i.key as item_key, i.name as item_name, i.unit as item_unit, i.stripe_meter from plan_items pi join items i on i.id = pi.item_id where pi.plan_id = ? order by i.id`, p.id),
  }));
}
const plan = (id) => { const p = db.get("select * from plans where id = ?", id); if (p) p.items = db.all(`select pi.*, i.key as item_key, i.name as item_name, i.unit as item_unit, i.stripe_meter from plan_items pi join items i on i.id = pi.item_id where pi.plan_id = ? order by i.id`, id); return p; };
const simNow = (c) => (c.sim_time || Math.floor(Date.now() / 1000));

const simOf = (cid) => { const r = cid && db.get("select sim_time from companies where id = ?", cid); return r ? r.sim_time : null; };
function logAction(a) {
  const r = db.run("insert into actions(company_id, customer_id, who, what, stripe_id, undo, saved_cents, sim_at, notice_days, saves) values(?,?,?,?,?,?,?,?,?,?)",
    a.company_id || null, a.customer_id || null, a.who || "UnitIQ", a.what, a.stripe_id || null, a.undo ? JSON.stringify(a.undo) : null, Math.round(a.saved_cents || 0), simOf(a.company_id), a.notice_days ?? null, a.saves ? Math.round(a.saves) : null);
  return Number(r.lastInsertRowid);
}
// An email to a customer: stored (their billing page inbox), sent by the email setting, and
// announced to the company's own tools as a message.sent event.
// meta names the message and its figures, so a customer's page can show it in their own language
function mail(cust, subject, body, meta) {
  const sim = simOf(cust.company_id);
  const id = Number(db.run("insert into inbox(company_id, customer_id, to_email, subject, body, sim_at, meta) values(?,?,?,?,?,?,?)", cust.company_id, cust.id, cust.email, subject, body, sim, meta ? JSON.stringify(meta) : null).lastInsertRowid);
  const c = db.get("select slug, name from companies where id = ?", cust.company_id) || {};
  const row = { id, to_email: cust.email, subject, body, sim_at: sim };
  N.sendEmail(row, c.slug, c.name).then((status) => N.emit(cust.company_id, "message.sent", { message_id: id, customer: { id: cust.id, name: cust.name, email: cust.email }, subject, body, email: status }, sim));
}
// A notice to the company's own team (the bell, the Messages page) and an event for its tools.
function notice(companyId, customerId, kind, title, body, link) {
  const sim = simOf(companyId);
  const id = Number(db.run("insert into notices(company_id, customer_id, kind, title, body, link, sim_at) values(?,?,?,?,?,?,?)", companyId, customerId || null, kind, title, body || "", link || null, sim).lastInsertRowid);
  const cu = customerId ? db.get("select id, name, email from customers where id = ?", customerId) : null;
  N.emit(companyId, `notice.${kind}`, { notice_id: id, title, body: body || "", customer: cu }, sim);
  return id;
}
const hasEconomy = (cid) => !!db.get("select 1 from rate_card where company_id = ? and tier = 'economy'", cid);
// what a customer is set to earn the company this period, at their pace
function profitNow(custId) { const s = snapshot(custId); return { bill: s.projBill, cost: s.projCost, profit: s.projBill - s.projCost }; }
const profitLine = (a, b) => `Projected this period: bill ${P.money(a.bill)} to ${P.money(b.bill)}, cost ${P.money(a.cost)} to ${P.money(b.cost)}, profit ${P.money(a.profit)} to ${P.money(b.profit)}.`;

// ---------- Stripe set-up for a company ----------
async function setupPlatform() {
  if (!db.setting("mock_webhook_secret")) db.setSetting("mock_webhook_secret", "whsec_mock_" + crypto.randomBytes(16).toString("hex"));
  const key = `portal_config_${MODE()}`;
  if (!db.setting(key)) {
    const cfg = await stripe(null).post("/v1/billing_portal/configurations", {
      business_profile: { headline: "Billing, powered by UnitIQ" },
      features: { invoice_history: { enabled: true }, payment_method_update: { enabled: true }, customer_update: { enabled: true, allowed_updates: ["email", "address", "tax_id"] } },
    }, "Set up the customer portal");
    db.setSetting(key, cfg.id);
  }
}

// The customer portal made before the app was renamed: give it the new headline once.
async function renamePortal() {
  const key = `portal_config_${MODE()}`, id = db.setting(key);
  if (!id || db.setting(`${key}_unitiq`)) return;
  await stripe(null).post(`/v1/billing_portal/configurations/${id}`, { business_profile: { headline: "Billing, powered by UnitIQ" } }, "Rename the customer portal to UnitIQ");
  db.setSetting(`${key}_unitiq`, true);
}

async function setupCompanyStripe(cid) {
  const c = company(cid), S = stripe(cid), st = c.stripe;
  if (st.mode && st.mode !== MODE()) throw new Error(`${c.name} was set up in ${st.mode} mode. Run setup again with --fresh to switch modes.`);
  st.mode = MODE();
  if (!st.product) st.product = (await S.post("/v1/products", { name: c.name, metadata: { mg_company: c.slug } }, `Create the ${c.name} product`)).id;
  let existing = null;
  for (const it of items(cid)) {
    if (it.stripe_meter) continue;
    const event_name = `mg_${c.slug}_${it.key}`.replace(/[^a-z0-9_]/gi, "_").toLowerCase();
    if (!existing) existing = (await S.get("/v1/billing/meters", { limit: 100 }, "List meters")).data || [];
    let m = existing.find((x) => x.event_name === event_name && x.status === "active");
    if (!m) m = await S.post("/v1/billing/meters", {
      display_name: `${c.name}: ${it.name}`, event_name, default_aggregation: { formula: "sum" },
      customer_mapping: { type: "by_id", event_payload_key: "stripe_customer_id" }, value_settings: { event_payload_key: "value" },
    }, `Meter for ${it.name}`);
    db.run("update items set stripe_meter = ?, event_name = ? where id = ?", m.id, event_name, it.id);
  }
  for (const p of plans(cid)) await ensurePlanPrices(c, p, st.product);
  if (!st.coupon) st.coupon = (await S.post("/v1/coupons", { percent_off: 30, duration: "repeating", duration_in_months: 12, name: "Plan move, 30% off for 12 months" }, "Coupon for plan moves")).id;
  db.run("update companies set stripe = ? where id = ?", JSON.stringify(st), cid);
}

async function ensurePlanPrices(c, p, product) {
  const S = stripe(c.id);
  if (p.base_cents > 0 && !p.stripe_base_price) {
    const pr = await S.post("/v1/prices", { product, currency: c.currency, unit_amount: p.base_cents, nickname: `${p.name} plan`, recurring: { interval: "month", usage_type: "licensed" }, metadata: { mg_plan: p.id } }, `${p.name}: monthly fee`);
    db.run("update plans set stripe_base_price = ? where id = ?", pr.id, p.id);
  }
  for (const pi of p.items) if (!pi.stripe_price) await createItemPrice(c, p, pi, pi.unit_cents, product);
}
async function createItemPrice(c, p, pi, unitCents, product) {
  const it = db.get("select * from items where id = ?", pi.item_id);
  const body = { product: product || c.stripe.product, currency: c.currency, nickname: `${p.name}: ${it.name}`, recurring: { interval: "month", usage_type: "metered", meter: it.stripe_meter }, metadata: { mg_plan: p.id, mg_item: it.id } };
  if (pi.included > 0) Object.assign(body, { billing_scheme: "tiered", tiers_mode: "graduated", tiers: [{ up_to: Math.round(pi.included), unit_amount: 0 }, { up_to: "inf", unit_amount_decimal: String(unitCents) }] });
  else Object.assign(body, { billing_scheme: "per_unit", unit_amount_decimal: String(unitCents) });
  const pr = await stripe(c.id).post("/v1/prices", body, `${p.name}: ${pi.included > 0 ? `${P.fmt(pi.included)} ${P.pl(it.unit)} included, then ` : ""}${P.cents(unitCents)} per ${it.unit}`);
  db.run("update plan_items set stripe_price = ?, unit_cents = ? where plan_id = ? and item_id = ?", pr.id, unitCents, p.id, pi.item_id);
  db.run("insert or replace into prices(stripe_id, plan_id, item_id, unit_cents, included) values(?,?,?,?,?)", pr.id, p.id, pi.item_id, unitCents, pi.included || 0);
  return pr.id;
}
// The prices a customer really pays. Someone who joined before a price change keeps the
// older price until they are moved, so their bill is worked out at that price.
function custItems(cust, p) {
  const ids = J(cust.price_ids, {});
  return p.items.map((i) => {
    const id = ids[i.item_id];
    if (!id || id === i.stripe_price) return i;
    const old = db.get("select unit_cents, included from prices where stripe_id = ?", id);
    return old ? { ...i, unit_cents: old.unit_cents, included: old.included, stripe_price: id, older: true } : i;
  });
}
function setPriceIds(custId, p) {
  db.run("update customers set price_ids = ? where id = ?", JSON.stringify(Object.fromEntries(p.items.map((i) => [i.item_id, i.stripe_price]))), custId);
}

// A test clock holds at most 3 customers, so each company gets as many clocks as it needs,
// all kept at the same time.
async function clockFor(c) {
  const st = c.stripe; st.clocks = st.clocks || [];
  for (const id of st.clocks) if (db.get("select count(*) n from customers where stripe_clock = ?", id).n < 3) return id;
  const ck = await stripe(c.id).post("/v1/test_helpers/test_clocks", { frozen_time: simNow(c), name: `${c.name} ${st.clocks.length + 1}` }, "New test clock (3 customers each)");
  st.clocks.push(ck.id);
  db.run("update companies set stripe = ? where id = ?", JSON.stringify(st), c.id);
  return ck.id;
}

// A full billing address for each demo customer. Some Stripe accounts (India, for example) refuse to charge
// a customer abroad without a name and a full address, so every customer gets one for their country.
const ADDR = {
  US: ["100 Pine Street", "San Francisco", "94111", "CA"], GB: ["12 Clerkenwell Road", "London", "EC1M 5PA"], DE: ["Torstrasse 101", "Berlin", "10119"], FR: ["18 Rue de Paradis", "Paris", "75010"],
  IT: ["Via Toledo 256", "Napoli", "80132"], ES: ["Calle de Atocha 34", "Madrid", "28012"], CA: ["220 King Street West", "Toronto", "M5H 1K4", "ON"], AU: ["45 Clarence Street", "Sydney", "2000", "NSW"],
  AE: ["Sheikh Zayed Road 12", "Dubai", "00000"], SA: ["King Fahd Road 88", "Riyadh", "12214"], LB: ["Hamra Street 40", "Beirut", "1103"], BR: ["Rua Augusta 1500", "Sao Paulo", "01304-001", "SP"],
  MX: ["Avenida Reforma 222", "Ciudad de Mexico", "06600"], IN: ["14 Residency Road", "Bengaluru", "560025", "KA"], PK: ["22 Mall Road", "Lahore", "54000"], SG: ["8 Marina View", "Singapore", "018960"],
};
function addressFor(country) {
  const cc = String(country || "US").toUpperCase(), a = ADDR[cc] || ADDR.US;
  return { line1: a[0], city: a[1], postal_code: a[2], ...(a[3] ? { state: a[3] } : {}), country: ADDR[cc] ? cc : "US" };
}
// A charge Stripe refused on a good test card: try once more, and write down Stripe's reason if it fails again.
function noteError(who, msg) { try { require("fs").appendFileSync(require("path").join(__dirname, "..", "data", "payment-errors.txt"), `${new Date().toISOString()}  ${who}: ${msg}\n`); } catch { /* a note only */ } }
async function retryInvoice(cus, inv) {
  db.setSetting(`retry_${inv.id}`, "1");
  try {
    await stripe(cus.company_id).post(`/v1/customers/${cus.stripe_customer}`, { name: cus.name, address: addressFor(cus.country) }, `Check ${cus.name}'s billing address`);
    const paid = await stripe(cus.company_id).post(`/v1/invoices/${inv.id}/pay`, {}, `Charge ${cus.name}'s invoice ${inv.number || inv.id} again`);
    mirrorInvoice(paid);
    if (paid.status === "paid") { db.run("update customers set status = 'active' where id = ?", cus.id); return true; }
    noteError(cus.name, `invoice ${inv.number || inv.id} is ${paid.status}`);
  } catch (e) { noteError(cus.name, e.message); }
  return false;
}
// Customers whose first invoice was refused: add the full address in Stripe and try the open invoices again.
async function fixPayments(log = () => {}) {
  let fixed = 0, failed = 0, firstError = null;
  // once: a full billing address on every customer made before addresses were sent
  if (!db.setting("addr_backfill", null)) {
    for (const r of db.all("select id from customers where stripe_customer is not null and status != 'past_due'")) {
      const cust = customer(r.id);
      try { await stripe(cust.company_id).post(`/v1/customers/${cust.stripe_customer}`, { name: cust.name, address: addressFor(cust.country) }, `Add ${cust.name}'s billing address`); } catch (e) { log(`  ${cust.name}: ${e.message.slice(0, 120)}`); }
    }
    db.setSetting("addr_backfill", "1");
  }
  for (const r of db.all("select distinct c.id from customers c left join invoices i on i.customer_id = c.id and i.status = 'open' where c.card != 'fail' and c.stripe_customer is not null and (c.status = 'past_due' or i.stripe_id is not null)")) {
    const cust = customer(r.id), S = stripe(cust.company_id);
    try {
      await S.post(`/v1/customers/${cust.stripe_customer}`, { name: cust.name, address: addressFor(cust.country) }, `Add ${cust.name}'s billing address`);
      const open = await S.get("/v1/invoices", { customer: cust.stripe_customer, status: "open", limit: 10 }, `Find ${cust.name}'s unpaid invoices`);
      for (const inv of (open.data || []).filter((i) => i.status === "open")) { const paid = await S.post(`/v1/invoices/${inv.id}/pay`, {}, `Charge ${cust.name}'s invoice ${inv.number || inv.id} again`); mirrorInvoice(paid); }
      db.run("update customers set status = 'active' where id = ?", cust.id);
      if (cust.stripe_subscription) await refreshPeriod(cust.id);
      fixed++; log(`  ${cust.name}: paid`);
    } catch (e) { failed++; firstError = firstError || e.message; noteError(cust.name, e.message); log(`  ${cust.name}: ${e.message.slice(0, 160)}`); }
  }
  return { fixed, failed, firstError };
}
async function createStripeCustomer(custId, card) {
  const cust = customer(custId), c = company(cust.company_id), S = stripe(c.id), p = plan(cust.plan_id);
  const clock = await clockFor(c);
  const sc = await S.post("/v1/customers", { name: cust.name, email: cust.email, test_clock: clock, address: addressFor(cust.country), metadata: { mg_company: c.slug, mg_customer: cust.id } }, `Create ${cust.name}`);
  db.run("update customers set stripe_customer = ?, stripe_clock = ? where id = ?", sc.id, clock, cust.id);
  const pm = await S.post(`/v1/payment_methods/${card === "fail" ? "pm_card_chargeCustomerFail" : "pm_card_visa"}/attach`, { customer: sc.id }, card === "fail" ? "Save test card 0341 (charges will fail)" : "Save test card 4242");
  await S.post(`/v1/customers/${sc.id}`, { invoice_settings: { default_payment_method: pm.id } }, "Make it the default card");
  return startSubscription(cust.id, p);
}
async function startSubscription(custId, p) {
  const cust = customer(custId), S = stripe(cust.company_id);
  const subItems = [];
  if (p.stripe_base_price) subItems.push({ price: p.stripe_base_price, quantity: 1 });
  for (const pi of p.items) subItems.push({ price: pi.stripe_price });
  const sub = await S.post("/v1/subscriptions", { customer: cust.stripe_customer, items: subItems, metadata: { mg_plan: p.id, mg_customer: cust.id } }, `Start ${p.name} for ${cust.name}`);
  const per = periodOf(sub);
  db.run("update customers set stripe_subscription = ?, period_start = ?, period_end = ?, status = 'active' where id = ?", sub.id, per.start, per.end, cust.id);
  setPriceIds(cust.id, p);
  await ensureAlerts(cust.id);
  return sub;
}
function periodOf(sub) {
  const it = sub.items && sub.items.data && sub.items.data[0];
  return { start: sub.current_period_start || (it && it.current_period_start), end: sub.current_period_end || (it && it.current_period_end) };
}
async function refreshPeriod(custId) {
  const cust = customer(custId);
  if (!cust.stripe_subscription) return;
  const sub = await stripe(cust.company_id).get(`/v1/subscriptions/${cust.stripe_subscription}`, null, `Read ${cust.name}'s subscription`);
  const per = periodOf(sub);
  db.run("update customers set period_start = ?, period_end = ? where id = ?", per.start, per.end, cust.id);
  return sub;
}

// Usage alerts at 75%, 90% and 100% of each included allowance. Stripe fires each alert once,
// so UnitIQ creates a fresh set at the start of every billing period.
async function ensureAlerts(custId) {
  const cust = customer(custId), c = company(cust.company_id);
  if (!c.rules.warnings || cust.alerts_period === cust.period_start || !cust.stripe_customer) return;
  for (const pi of plan(cust.plan_id).items) {
    if (!(pi.included > 0)) continue;
    // with a small allowance two levels can round to the same count (90% and 100% of 5 are both 5): keep the higher one
    const levels = [100, 90, 75].filter((pct, k, arr) => !arr.slice(0, k).some((h) => Math.ceil((pi.included * h) / 100) === Math.ceil((pi.included * pct) / 100))).reverse();
    for (const pct of levels) {
      await stripe(c.id).post("/v1/billing/alerts", {
        title: `${cust.name}: ${pct}% of included ${P.pl(pi.item_unit)}`, alert_type: "usage_threshold",
        usage_threshold: { gte: Math.ceil((pi.included * pct) / 100), meter: pi.stripe_meter, recurrence: "one_time", filters: [{ type: "customer", customer: cust.stripe_customer }] },
      }, `Warn ${cust.name} at ${pct}% of ${pi.item_name}`);
    }
  }
  db.run("update customers set alerts_period = ? where id = ?", cust.period_start, cust.id);
}

// ---------- usage ----------
function insertEvent(cust, e) {
  const tier = cust.economy ? "economy" : e.tier || "standard";
  const cost = P.costOf(e.resources, tier, rates(cust.company_id));
  const r = db.run("insert into usage_events(company_id, customer_id, item_id, ts, quantity, resources, cost_cents, success, tier, source, ref) values(?,?,?,?,?,?,?,?,?,?,?)",
    cust.company_id, cust.id, e.item_id, e.ts, e.quantity, JSON.stringify(e.resources || {}), cost.cents, e.success === false ? 0 : 1, tier, e.source || "api", e.ref || null);
  return { id: Number(r.lastInsertRowid), cost, tier };
}
async function sendMeter(cust, item, value, ts, identifier) {
  if (!(value > 0)) return;
  try {
    await stripe(cust.company_id).post("/v1/billing/meter_events", { event_name: item.event_name, timestamp: Math.floor(ts), identifier, payload: { stripe_customer_id: cust.stripe_customer, value: String(+value.toFixed(4)) } },
      `${P.fmt(value)} ${item.unit}${value === 1 ? "" : "s"} for ${cust.name}`);
  } catch (e) { if (!/identifier/i.test(e.message)) throw e; }
}

// Over the customer's own spending cap, new work waits instead of being billed.
function capReached(cust) {
  if (!cust.cap_cents) return false;
  const s = snapshotQuick(cust);
  return s.bill >= cust.cap_cents;
}

// Usage sent by a company's own app through the API.
async function ingest(companyId, body) {
  const c = company(companyId);
  const cust = body.customer_id ? customer(Number(body.customer_id)) : db.get("select id from customers where company_id = ? and lower(email) = lower(?)", companyId, String(body.customer || "")) && customer(db.get("select id from customers where company_id = ? and lower(email) = lower(?)", companyId, String(body.customer || "")).id);
  if (!cust || cust.company_id !== companyId) throw new Error("Unknown customer. Send their email as \"customer\".");
  const it = items(companyId).find((i) => i.key === body.item);
  if (!it) throw new Error(`Unknown item "${body.item}". This company bills: ${items(companyId).map((i) => i.key).join(", ")}`);
  if (cust.status !== "active") return { accepted: false, reason: "Customer is not active" };
  if (capReached(cust)) return { accepted: false, reason: "cap_reached", message: "The customer's spending cap is reached. Hold this request until they raise the cap." };
  const quantity = Number(body.quantity || 1);
  if (!(quantity > 0)) throw new Error("quantity must be above zero");
  const ts = simNow(c);
  const ev = insertEvent(cust, { item_id: it.id, quantity, resources: body.resources || {}, success: body.success !== false, ts, source: "api", ref: body.ref });
  if (body.success !== false) { await sendMeter(cust, it, quantity, ts, `mg_ev_${ev.id}`); db.run("update usage_events set meter_sent = 1 where id = ?", ev.id); }
  return { accepted: true, event_id: ev.id, cost_cents: +ev.cost.cents.toFixed(4), cost_parts: ev.cost.parts, unpriced_resources: ev.cost.missing };
}

// ---------- the demo simulator ----------
// Each customer's usage pattern comes from their profile in the database. Random numbers are
// seeded, so the same day always produces the same usage.
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gauss = (r) => { const u = Math.max(1e-9, r()), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
function dayEvents(cust, its, dayIdx, ts) {
  const pr = cust.profile || {}, r = rng(cust.id * 100003 + dayIdx * 7919);
  const out = [];
  const spike = pr.spikeDay && pr.spikeDay === dayIdx ? pr.spikeX || 4 : 1;
  for (const it of its) {
    const rate = ((pr.daily || {})[it.key] || 0) * spike;
    if (!rate) continue;
    let n = Math.floor(rate * (0.75 + 0.5 * r()) + r());
    const rec = it.recipe || {};
    for (let k = 0; k < n; k++) {
      const size = pr.size || 1;
      const qty = rec.qty ? Math.max(0.5, +(rec.qty.mean * size * (1 + (rec.qty.spread || 0) * gauss(r))).toFixed(1)) : 1;
      const makeRes = () => {
        const res = {};
        for (const [kind, spec] of Object.entries(rec.resources || {})) {
          if (spec.chance !== undefined && r() > spec.chance) continue;
          let v = spec.mean * (spec.perUnit === false ? 1 : qty) * size * Math.max(0.1, 1 + (spec.spread || 0) * gauss(r));
          v = /tokens|chars/.test(kind) ? Math.round(v) : +v.toFixed(2);
          if (v > 0) res[kind] = v;
        }
        return res;
      };
      if (r() < (pr.failRate ?? rec.failRate ?? 0.04)) out.push({ item_id: it.id, quantity: qty, resources: makeRes(), success: false, ts, source: "simulator" });
      out.push({ item_id: it.id, quantity: qty, resources: makeRes(), success: true, ts, source: "simulator" });
      // a rush order adds the rush item for the same quantity
      if (rec.rushItem && pr.rush && r() < pr.rush) {
        const rushIt = its.find((x) => x.key === rec.rushItem);
        if (rushIt) out.push({ item_id: rushIt.id, quantity: qty, resources: Object.fromEntries(Object.entries((rushIt.recipe || {}).resources || {}).map(([k, s]) => [k, +(s.mean * qty).toFixed(2)])), success: true, ts, source: "simulator" });
      }
    }
  }
  return out;
}

async function advanceClocks(c, to) {
  const S = stripe(c.id);
  for (const id of c.stripe.clocks || []) {
    const ck = await waitClock(c.id, id);
    if (ck.frozen_time < to) await S.post(`/v1/test_helpers/test_clocks/${id}/advance`, { frozen_time: to }, `Move ${c.name}'s test clock to ${P.day(to)}`);
  }
  for (const id of c.stripe.clocks || []) await waitClock(c.id, id);
  db.run("update companies set sim_time = ? where id = ?", to, c.id);
}
// Stripe can take several minutes to move a test clock past a month end (it makes the invoices
// first), so wait up to 20 minutes, checking less often as time goes on.
async function waitClock(cid, id) {
  const mock = MODE() === "mock", start = Date.now(), limit = Number(process.env.MG_CLOCK_WAIT_MS || 20 * 60 * 1000);
  for (let i = 0; ; i++) {
    const ck = await stripe(cid).get(`/v1/test_helpers/test_clocks/${id}`, null, i ? null : "Is the test clock ready?");
    if (ck.status === "ready") return ck;
    if (ck.status === "internal_failure") throw new Error("Stripe reported a test clock failure. Create a fresh set-up.");
    if (Date.now() - start > limit) throw new Error("Stripe is still moving the test clock after 20 minutes. Run it again later: it carries on where it stopped.");
    await sleep(Number(process.env.MG_POLL_MS || (mock ? 10 : i < 10 ? 2000 : 5000)));
  }
}

// Run whole days. Days are processed in chunks that never cross a billing period end, so each
// day's usage reaches Stripe before that period's invoice is made.
async function runDays(cid, n, onProgress) {
  n = Math.max(1, Math.min(62, Math.floor(Number(n) || 1)));
  let left = n;
  while (left > 0) {
    let c = company(cid);
    const t = simNow(c);
    const custs = db.all("select id from customers where company_id = ? and stripe_subscription is not null and status != 'cancelled'", cid).map((r) => customer(r.id));
    const nextEnd = Math.min(...custs.map((x) => x.period_end).filter((e) => e > t), Infinity);
    const chunkEnd = Math.min(t + left * DAY, nextEnd);
    const days = Math.max(1, Math.ceil((chunkEnd - t) / DAY));
    const its = items(cid);
    // 1. move the clocks to the end of the chunk (just before a period end, if there is one)
    const closing = chunkEnd === nextEnd;
    await advanceClocks(c, closing ? chunkEnd - 60 : chunkEnd);
    // 2. record each day's usage and send it to Stripe, one meter event per customer, item and day
    for (const cust of custs) {
      for (let d = 0; d < days; d++) {
        const ts = Math.min(t + d * DAY + DAY / 2, chunkEnd - 120);
        const fresh = customer(cust.id);
        if (fresh.status !== "active" && fresh.status !== "past_due") continue;
        if (!c.simulate) continue; // real usage only arrives through the usage API
        let evs = dayEvents(fresh, its, Math.floor(ts / DAY), ts);
        if (fresh.cap_cents && capReached(fresh)) { if (evs.length) logAction({ company_id: cid, customer_id: cust.id, who: "UnitIQ", what: `${evs.length} requests held: spending cap of ${P.money(fresh.cap_cents)} reached` }); continue; }
        const sums = {};
        for (const e of evs) { insertEvent(fresh, e); if (e.success) sums[e.item_id] = (sums[e.item_id] || 0) + e.quantity; }
        for (const [itemId, v] of Object.entries(sums)) await sendMeter(fresh, its.find((i) => i.id === Number(itemId)), v, ts, `mg_${cust.id}_${itemId}_${ts}`);
        db.run("update usage_events set meter_sent = 1 where customer_id = ? and ts = ? and success = 1", cust.id, ts);
      }
    }
    await new Promise((r) => setImmediate(r)); // let Stripe's messages about this chunk arrive
    // 3. at a period end: run the best-plan check, then let Stripe close the period
    if (closing) {
      // real Stripe adds up meter events in the background: give it a moment before the period closes
      if (MODE() !== "mock") await sleep(Number(process.env.MG_METER_SETTLE_MS || 5000));
      c = company(cid);
      for (const cust of custs.filter((x) => x.period_end === nextEnd)) { await creditOpenQuestions(cust.id); await bestPlanCheck(cust.id); }
      await advanceClocks(company(cid), chunkEnd + 60);
      for (const cust of custs.filter((x) => x.period_end === nextEnd)) {
        const sub = await refreshPeriod(cust.id);
        const fresh = customer(cust.id);
        if (fresh.pending && simNow(company(cid)) >= fresh.pending.at) await completeMove(fresh, sub);
        await ensureAlerts(cust.id);
      }
      await new Promise((r) => setImmediate(r));
    }
    left -= days;
    if (MODE() !== "mock") await pollEvents();
    await autoRules(cid);
    if (onProgress) onProgress(n - left, n);
  }
  return { days: n, now: simNow(company(cid)) };
}

// ---------- a customer's picture: usage, cost, bill and the decision ----------
function snapshotQuick(cust) {
  const c = company(cust.company_id), p = plan(cust.plan_id), t = simNow(c);
  const start = cust.period_start || t, end = cust.period_end || t + 30 * DAY;
  const rows = db.all("select item_id, success, sum(quantity) q, sum(cost_cents) cost from usage_events where customer_id = ? and ts >= ? and ts < ? group by item_id, success", cust.id, start, end);
  const qty = {}; let cost = 0;
  for (const r of rows) { cost += r.cost; if (r.success) qty[r.item_id] = (qty[r.item_id] || 0) + r.q; }
  const its = custItems(cust, p);
  const bill = P.planBill(p, its, qty);
  return { c, p, its, t, start, end, qty, cost, bill: bill.cents, billLines: bill.lines };
}
function snapshot(custId) {
  const cust = customer(custId), q = snapshotQuick(cust), { c, p, t, start, end } = q;
  // Pace for the whole period. Early in a period there is too little to go on, so the last
  // 30 days are used instead, when the customer has them.
  let projQty, projCost;
  const daysIn = (t - start) / DAY, since = db.get("select min(ts) m from usage_events where customer_id = ?", cust.id).m;
  if (daysIn < 7 && since && t - since >= 14 * DAY) {
    const rows = db.all("select item_id, success, sum(quantity) q, sum(cost_cents) cost from usage_events where customer_id = ? and ts >= ? and ts < ? group by item_id, success", cust.id, t - 30 * DAY, t);
    const f = (end - start) / (30 * DAY);
    projQty = {}; projCost = 0;
    for (const r of rows) { projCost += r.cost * f; if (r.success) projQty[r.item_id] = (projQty[r.item_id] || 0) + r.q * f; }
  } else {
    // a demo customer added mid-demo carries a few days of starting usage: pace it over those days
    const elapsed = Math.max(t - start, Math.min((cust.profile && cust.profile.seedDays) || 0, 30) * DAY);
    const ratio = (end - start) / Math.max(DAY, Math.min(end - start, elapsed));
    projQty = Object.fromEntries(Object.entries(q.qty).map(([k, v]) => [k, v * ratio]));
    projCost = q.cost * ratio;
  }
  const projBill = P.planBill(p, q.its, projQty).cents;
  const allPlans = plans(c.id);
  const pend = cust.pending ? { ...cust.pending, planName: (plan(cust.pending.plan_id) || {}).name } : null;
  const snap = { plan: p, planItems: q.its, qty: q.qty, projQty, bill: q.bill, projBill, cost: q.cost, projCost, status: cust.status, pending: pend };
  const decision = P.decide(snap, c, allPlans);
  return {
    id: cust.id, company_id: c.id, companyName: c.name, name: cust.name, email: cust.email, country: cust.country, status: cust.status,
    plan: { id: p.id, name: p.name, base_cents: p.base_cents, open: !!p.open, items: q.its.map((i) => ({ item_id: i.item_id, name: i.item_name, unit: i.item_unit, included: i.included, unit_cents: i.unit_cents, older: !!i.older })) },
    periodStart: start, periodEnd: end, now: t, qty: q.qty, projQty, bill: q.bill, billLines: q.billLines, projBill, cost: Math.round(q.cost), projCost: Math.round(projCost),
    // a warning shows only while it is still true (a bigger plan can make it go away)
    decision, pending: pend, warned: (Array.isArray(cust.warned) ? cust.warned : []).filter((w) => { const it = q.its.find((i) => i.item_id === w.item_id); return w.period === start && it && it.included > 0 && (q.qty[w.item_id] || 0) >= (it.included * w.pct) / 100; }), economy: !!cust.economy, pref: { tell: !!cust.pref_tell, auto: !!cust.pref_auto }, cap_cents: cust.cap_cents,
    stripe: { customer: cust.stripe_customer, subscription: cust.stripe_subscription, clock: cust.stripe_clock },
  };
}
function overview(cid) {
  const c = company(cid);
  const list = db.all("select id from customers where company_id = ? and status != 'pending_checkout' order by id", cid).map((r) => snapshot(r.id));
  const sum = (k) => list.reduce((a, x) => a + (x[k] || 0), 0);
  const given = db.get("select coalesce(sum(saved_cents),0) s from actions where company_id = ? and undone_at is null", cid).s;
  for (const x of list) x.openQuestions = db.get("select count(*) n from questions where customer_id = ? and status = 'open'", x.id).n;
  return { company: publicCompany(c), now: simNow(c), customers: list, totals: { revenue: sum("bill"), cost: sum("cost"), projRevenue: sum("projBill"), projCost: sum("projCost"), given, openQuestions: sum("openQuestions") } };
}
// The company's home dashboard: plan moves, usage, losses, where requests come from, and retention.
function insights(cid) {
  const c = company(cid), o = overview(cid), byName = {}, allPlans = plans(cid);
  for (const p of allPlans) byName[p.name] = p;
  // plan moves, from the action log (undone ones do not count)
  let up = 0, down = 0, savedUp = 0, savedDown = 0; const moves = [], movedUp = [], movedDown = [];
  for (const a of db.all("select a.*, cu.name cname, cu.plan_id cur, cu.pending from actions a left join customers cu on cu.id = a.customer_id where a.company_id = ? and a.undone_at is null and (a.what like 'Upgraded from %' or a.what like 'Move to %') order by a.id desc", cid)) {
    let dir;
    if (/^Upgraded from/.test(a.what)) dir = "up";
    else {
      const m = a.what.match(/^Move to (.+?)(?:, 30% off for 12 months)? on .*?(?: \(from (.+)\))?$/);
      const to = m && byName[m[1]], from = m && m[2] ? byName[m[2]] : null;
      dir = to && from ? (to.base_cents >= from.base_cents ? "up" : "down") : to && to.base_cents === Math.min(...allPlans.filter((p) => p.open).map((p) => p.base_cents)) ? "down" : "up";
    }
    if (dir === "up") { up++; savedUp += a.saves || 0; movedUp.push(a.customer_id); } else { down++; savedDown += a.saves || 0; movedDown.push(a.customer_id); }
    if (moves.length < 8) moves.push({ customer: a.cname, what: a.what.replace(/ \(from .+\)$/, ""), dir, at: a.sim_at, saves: a.saves || 0 });
  }
  // usage this period, by item, across all customers
  const its = items(cid), usage = its.map((i) => ({ name: i.name, unit: i.unit, qty: 0 })), requests = {};
  let reqs = 0;
  for (const x of o.customers) {
    const cu = customer(x.id);
    for (const r of db.all("select item_id, sum(quantity) q, sum(case when ref like 'seed:%' then cast(substr(ref, 6) as integer) else 1 end) n from usage_events where customer_id = ? and success = 1 and ts >= ? and ts < ? group by item_id", x.id, x.periodStart, x.periodEnd)) {
      const u = usage[its.findIndex((i) => i.id === r.item_id)]; if (u) u.qty += r.q;
      const cc = (cu.country || "??").toUpperCase(); requests[cc] = requests[cc] || { country: cc, requests: 0, revenue: 0, customers: 0 }; requests[cc].requests += r.n; reqs += r.n;
    }
    const cc = (cu.country || "??").toUpperCase(); requests[cc] = requests[cc] || { country: cc, requests: 0, revenue: 0, customers: 0 }; requests[cc].revenue += x.projBill; requests[cc].customers++;
  }
  // customers who cost more to serve than they pay, at their pace
  const losing = o.customers.filter((x) => x.projCost > x.projBill).map((x) => ({ id: x.id, name: x.name, plan: x.plan.name, country: x.country, loss: x.projCost - x.projBill, bill: x.projBill, cost: x.projCost, fix: x.decision.move ? x.decision.move.text : null })).sort((a, b) => b.loss - a.loss);
  // what the moves did to this period's numbers, for the customers who moved (their use is the same, so cost to serve is unchanged)
  const side = (ids) => { const xs = o.customers.filter((x) => ids.includes(x.id)); return { customers: xs.length, revenue: xs.reduce((a, x) => a + x.projBill, 0), cost: xs.reduce((a, x) => a + x.projCost, 0) }; };
  const impact = { up: side(movedUp), down: side(movedDown) };
  // retention: who is still with us, who we looked after, and the revenue they bring
  // retained: still a customer (a failed card is a payment to sort out, not a customer lost)
  const kept = (x) => !/cancel|churn/.test(x.status || "");
  const active = o.customers.filter(kept).length, atRisk = o.customers.filter((x) => kept(x) && x.status !== "active").length;
  const helped = new Set(db.all("select distinct customer_id id from actions where company_id = ? and undone_at is null and customer_id is not null and who like 'UnitIQ%'", cid).map((r) => r.id));
  for (const r of db.all("select distinct customer_id id from inbox where company_id = ?", cid)) helped.add(r.id);
  const warnedNow = o.customers.filter((x) => (x.warned || []).length).length;
  const keptRevenue = o.customers.filter((x) => helped.has(x.id) && kept(x)).reduce((a, x) => a + x.projBill, 0);
  const packs = db.get("select count(*) n, coalesce(sum(paid_cents),0) paid from packs where company_id = ? and done = 1", cid);
  const questions = db.get("select count(*) n, sum(case when status != 'open' then 1 else 0 end) done from questions where company_id = ?", cid);
  const suggestions = o.customers.filter((x) => x.decision.move && x.decision.move.kind === "cheaper" && !x.pending).map((x) => { const cu = customer(x.id); const to = allPlans.find((p) => p.id === x.decision.move.plan_id) || {};
    return { id: x.id, name: x.name, country: x.country, from: x.plan.name, to: x.decision.move.planName, saves: x.decision.move.saves, up: (to.base_cents || 0) > (x.plan.base_cents || 0), sent: !!(cu.suggested && cu.suggested.plan_id === x.decision.move.plan_id) }; }).sort((a, b) => b.saves - a.saves);
  const planMix = allPlans.map((p) => ({ name: p.name, open: !!p.open, customers: o.customers.filter((x) => x.plan.id === p.id).length })).filter((p) => p.customers || p.open);
  return {
    company: publicCompany(c), customers: o.customers.length, totals: o.totals, moves: { up, down, savedUp, savedDown, recent: moves, upList: movedUp, downList: movedDown }, usage, requests: Object.values(requests).sort((a, b) => b.requests - a.requests), reqs, losing,
    lossTotal: losing.reduce((a, x) => a + x.loss, 0), impact, planMix, packs, suggestions, savesTotal: suggestions.reduce((a, x) => a + x.saves, 0),
    retention: { active, atRisk, rate: o.customers.length ? Math.round((active / o.customers.length) * 100) : 100, helped: o.customers.filter((x) => helped.has(x.id)).length, warnedNow, keptRevenue, given: o.totals.given, questions: questions.n || 0, answered: questions.done || 0 },
  };
}
function publicCompany(c) {
  return { id: c.id, slug: c.slug, name: c.name, sells: c.sells, unit_label: c.unit_label, target_margin: c.target_margin, notice_days: c.notice_days, suggest_mode: c.suggest_mode, min_saving_cents: c.min_saving_cents,
    fee_pct: c.fee_pct, fee_fixed_cents: c.fee_fixed_cents, min_charge_cents: c.min_charge_cents, max_fee_share: c.max_fee_share, paused: !!c.paused, sim_time: c.sim_time, rules: c.rules, simulate: !!c.simulate, industry: c.industry, idea: c.idea, label: c.industry ? `${c.industry} · ${c.name}` : c.name, mode: MODE() };
}

async function customerDetail(custId) {
  const s = snapshot(custId), cust = customer(custId);
  try {
    if (cust.stripe_subscription) {
      const inv = await stripe(cust.company_id).post("/v1/invoices/create_preview", { customer: cust.stripe_customer, subscription: cust.stripe_subscription }, `Preview ${cust.name}'s next invoice`);
      s.preview = { subtotal: inv.subtotal, total: inv.total, lines: inv.lines.data.map((l) => { const pid = (l.pricing && l.pricing.price_details && l.pricing.price_details.price) || (l.price && l.price.id) || null; return { text: l.description, amount: l.amount, price_id: pid, usage: !!(pid && db.get("select 1 from prices where stripe_id = ?", pid)) }; }), credits: (inv.total_pretax_credit_amounts || []).reduce((a, x) => a + x.amount, 0), discount: (inv.total_discount_amounts || []).reduce((a, x) => a + x.amount, 0) };
    }
  } catch (e) { s.preview = { error: e.message }; }
  s.usage = db.all("select ts, item_id, quantity, cost_cents, success, resources, tier from usage_events where customer_id = ? and ts >= ? and ts < ? order by ts", custId, s.periodStart, s.periodEnd);
  const its = items(cust.company_id), rc = rates(cust.company_id);
  const byKind = {};
  for (const u of s.usage) for (const part of P.costOf(J(u.resources, {}), u.tier, rc).parts) { byKind[part.kind] = byKind[part.kind] || { label: part.label, cents: 0, qty: 0, unit: (rc.find((r) => r.kind === part.kind) || {}).unit_label }; byKind[part.kind].cents += part.cents; byKind[part.kind].qty += part.qty; }
  s.costByKind = Object.values(byKind).sort((a, b) => b.cents - a.cents);
  s.items = its.map((i) => ({ id: i.id, name: i.name, unit: i.unit }));
  s.hasEconomy = hasEconomy(cust.company_id);
  s.lang = cust.lang || "en"; s.packs = packsFor(custId); s.companySlug = company(cust.company_id).slug;
  // the customer's account: credit waiting for the next invoice, and what they paid this period
  const grants = db.all("select what from actions where customer_id = ? and undone_at is null and stripe_id like 'credgr%' and coalesce(sim_at, 0) >= ?", custId, cust.period_start || 0)
    .reduce((a, r) => a + Math.round(Number(((r.what.match(/^\$([\d,.]+) credit/) || [])[1] || "0").replace(/,/g, "")) * 100), 0);
  const paidNow = db.get("select coalesce(sum(total), 0) n from invoices where customer_id = ? and status = 'paid' and created >= ?", custId, cust.period_start || 0).n;
  // credit packs are paid through Checkout, not on an invoice: count them too
  const packPaid = db.get("select coalesce(sum(paid_cents), 0) n from packs where customer_id = ? and done = 1", custId).n;
  s.balance = { credit: grants, paid: paidNow + packPaid };
  // only the plan id leaves for a customer: the decision's reasons talk about costs
  s.suggest = s.decision && s.decision.move ? s.decision.move.plan_id : null;
  s.questions = db.all("select * from questions where customer_id = ? order by id desc limit 12", custId);
  s.days = Object.values(s.usage.reduce((m, u) => { const d = Math.floor(u.ts / DAY); m[d] = m[d] || { day: d * DAY, cost: 0, qty: 0 }; m[d].cost += u.cost_cents; if (u.success) m[d].qty += u.quantity; return m; }, {}));
  delete s.usage;
  s.actions = db.all("select * from actions where customer_id = ? order by id desc limit 40", custId).map((a) => ({ ...a, undo: J(a.undo, null) }));
  s.inbox = db.all("select * from inbox where customer_id = ? order by id desc limit 40", custId);
  s.invoices = db.all("select stripe_id, number, status, total, subtotal, created, url from invoices where customer_id = ? order by created desc limit 12", custId);
  const allPlans = plans(cust.company_id).filter((p) => p.open || p.id === cust.plan_id);
  s.plans = allPlans.map((p) => { const pi = p.id === cust.plan_id ? custItems(cust, p) : p.items; return { id: p.id, name: p.name, base_cents: p.base_cents, open: !!p.open, items: pi.map((i) => ({ name: i.item_name, unit: i.item_unit, included: i.included, unit_cents: i.unit_cents })), billAtPace: P.planBill(p, pi, s.projQty).cents }; });
  return s;
}

// ---------- actions ----------
async function addCredit(custId, cents, reason, who, opts = {}) {
  const cust = customer(custId); cents = Math.round(Number(cents));
  if (!(cents > 0)) throw new Error("Enter an amount above zero");
  const g = await stripe(cust.company_id).post("/v1/billing/credit_grants", {
    customer: cust.stripe_customer, name: String(reason || "Credit").slice(0, 100), category: opts.paid ? "paid" : "promotional",
    amount: { type: "monetary", monetary: { currency: "usd", value: cents } }, applicability_config: { scope: { price_type: "metered" } },
  }, `Credit ${P.money(cents)} to ${cust.name}`);
  logAction({ company_id: cust.company_id, customer_id: cust.id, who: who || "Finance team", what: `${P.money(cents)} credit: ${reason || "Credit"}`, stripe_id: g.id, undo: { kind: "voidGrant", id: g.id }, saved_cents: opts.saved ?? cents });
  if (!opts.quiet) mail(cust, `A ${P.money(cents)} credit was added`, `${reason || "A credit"}. It comes off the usage on your next invoice.`, { k: "credit", amt: cents, reason: opts.reasonMeta || null });
  return g;
}

// ---------- the rules UnitIQ cannot break, with what happened under each ----------
function trustRules(cid) {
  const c = company(cid), q = (sql, ...a) => db.get(sql, ...a);
  const ev = q("select count(*) n, sum(success = 0) failed from usage_events where company_id = ?", cid);
  const rises = q("select count(*) n, min(notice_days) shortest from actions where company_id = ? and notice_days is not null", cid);
  const qs = q("select count(*) n, sum(status = 'open') open, sum(status = 'credited') credited, sum(status = 'explained') explained, sum(status = 'credited' and who_auto) auto from (select status, reply like 'Not answered%' who_auto from questions where company_id = ?)", cid);
  const auto = q("select count(*) n, sum(undo is not null) undoable from actions where company_id = ? and who like 'UnitIQ%'", cid);
  const fee = db.setting("fee", {});
  return [
    { rule: "A paying customer's work is never stopped", how: "Usage is always accepted. Only a cap the customer sets for themselves can hold new work.", seen: `${P.fmt(ev.n)} pieces of work accepted` },
    { rule: "No price rise without notice", how: `A higher price starts at a renewal at least ${c.notice_days} days after the notice email. Settings refuse anything under 30 days.`, seen: rises.n ? `${rises.n} rises scheduled, shortest notice ${rises.shortest} days` : "No price rises yet" },
    { rule: "Failed work is never billed", how: "A failed attempt is costed for the company but never sent to Stripe's meter.", seen: `${P.fmt(ev.failed || 0)} failed attempts, $0.00 billed for them` },
    { rule: "A questioned line is answered before the invoice closes", how: "If nobody credits or explains it in time, UnitIQ credits it in full before Stripe finalises the invoice.", seen: qs.n ? `${qs.n} question${qs.n === 1 ? "" : "s"}: ${qs.credited || 0} credited (${qs.auto || 0} automatically), ${qs.explained || 0} explained, ${qs.open || 0} open` : "No questions yet" },
    { rule: "Every automatic action can be seen and undone", how: "Each one is in the action log with the Stripe object it made. Pause stops them all at once.", seen: `${auto.n} automatic actions, ${auto.undoable || 0} with an undo` },
    { rule: "Customers never see the company's costs", how: "The customer billing page is built from a separate, filtered answer: no costs, profit or internal log.", seen: "Checked by the automatic tests" },
    { rule: "UnitIQ's own fee is capped", how: `${fee.rate}% of billing, never above ${P.money(fee.cap_cents)} a month.`, seen: "Checked on every fee invoice" },
  ];
}

// ---------- questions on an invoice line ----------
// A customer can question any usage line before the invoice is final. Finance credits it or explains it.
// Rule: a question still open when the period closes is credited in full, so nobody pays a charge
// they asked about without an answer.
function askQuestion(custId, b, who) {
  const cust = customer(custId), c = company(cust.company_id);
  const amount = Math.round(Number(b.amount_cents));
  if (!(amount > 0)) throw new Error("Pick a usage line with an amount to question");
  const text = String(b.text || "").trim().slice(0, 500);
  if (text.length < 3) throw new Error("Say in a few words what looks wrong");
  if (db.get("select 1 from questions where customer_id = ? and period = ? and status = 'open' and (line = ? or (price_id is not null and price_id = ?))", cust.id, cust.period_start, String(b.line), b.price_id || ""))
    throw new Error("You have already asked about this line. Finance will answer before the invoice is final.");
  const id = Number(db.run("insert into questions(company_id, customer_id, period, line, price_id, amount_cents, text, who, asked_at) values(?,?,?,?,?,?,?,?,?)",
    c.id, cust.id, cust.period_start, String(b.line).slice(0, 200), b.price_id || null, amount, text, who || cust.name, simNow(c)).lastInsertRowid);
  logAction({ company_id: c.id, customer_id: cust.id, who: who || cust.name, what: `Questioned "${String(b.line).slice(0, 80)}" (${P.money(amount)}): ${text}` });
  notice(c.id, cust.id, "question", `${cust.name} questioned a charge`, `"${String(b.line).slice(0, 80)}" (${P.money(amount)}): ${text}. Answer before ${P.day(cust.period_end)} or it is credited in full.`, `#/c/${c.id}/safety`);
  mail(cust, "We got your question", `About "${String(b.line).slice(0, 80)}". The ${c.name} team will answer before ${P.day(cust.period_end)}. If nobody answers by then, the line is credited in full.`, { k: "qgot", line: String(b.line).slice(0, 80), co: c.name, date: cust.period_end });
  return { id };
}
async function answerQuestion(qid, b, who) {
  const q = db.get("select * from questions where id = ?", qid);
  if (!q) throw new Error("No such question");
  if (q.status !== "open") throw new Error("This question has already been answered");
  const cust = customer(q.customer_id), c = company(q.company_id);
  const reply = String(b.reply || "").trim().slice(0, 500);
  if (b.action === "credit") {
    const cents = Math.min(q.amount_cents, Math.round(Number(b.cents || q.amount_cents)));
    if (!(cents > 0)) throw new Error("Enter an amount above zero");
    await addCredit(cust.id, cents, `Questioned line: ${q.line}`.slice(0, 100), who, { reasonMeta: { k: "rq", line: q.line } });
    db.run("update questions set status = 'credited', credit_cents = ?, reply = ?, answered_at = ? where id = ?", cents, reply || null, simNow(c), qid);
    mail(cust, "Your question: credited", `${P.money(cents)} off "${q.line}".${reply ? " " + reply : ""}`, { k: "qcred", amt: cents, line: q.line, reply: reply || "" });
    return { status: "credited", cents };
  }
  if (b.action === "explain") {
    if (reply.length < 5) throw new Error("Write the explanation the customer will read");
    db.run("update questions set status = 'explained', reply = ?, answered_at = ? where id = ?", reply, simNow(c), qid);
    logAction({ company_id: c.id, customer_id: cust.id, who: who || "Finance team", what: `Explained "${q.line.slice(0, 80)}": ${reply}` });
    mail(cust, "Your question: answered", `About "${q.line}": ${reply} If you still disagree, reply from your billing page.`, { k: "qans", line: q.line, reply });
    return { status: "explained" };
  }
  throw new Error("Choose credit or explain");
}
async function creditOpenQuestions(custId) {
  const cust = customer(custId), c = company(cust.company_id);
  if (!c.rules.creditOpenQuestions) return;
  for (const q of db.all("select * from questions where customer_id = ? and status = 'open'", custId)) {
    await addCredit(cust.id, q.amount_cents, `Unanswered question: ${q.line}`.slice(0, 100), "UnitIQ", { reasonMeta: { k: "ru", line: q.line } });
    db.run("update questions set status = 'credited', credit_cents = ?, reply = ?, answered_at = ? where id = ?", q.amount_cents, "Not answered before the invoice closed, so credited in full.", simNow(c), q.id);
    notice(c.id, cust.id, "question_credited", `Unanswered question credited: ${cust.name}`, `"${q.line}" was not answered before the invoice closed, so ${P.money(q.amount_cents)} was credited in full.`, `#/c/${c.id}/safety`);
  }
}

async function undo(actionId, user) {
  const a = db.get("select * from actions where id = ?", actionId);
  if (!a || !a.undo || a.undone_at) throw new Error("Nothing to undo here");
  const u = J(a.undo, {}), S = stripe(a.company_id);
  if (u.kind === "voidGrant") await S.post(`/v1/billing/credit_grants/${u.id}/void`, {}, "Undo: void the credit");
  if (u.kind === "releaseSchedule") await S.post(`/v1/subscription_schedules/${u.id}/release`, {}, "Undo: cancel the scheduled change");
  if (u.kind === "releaseSchedule" || u.kind === "pending") db.run("update customers set pending = null where id = ?", a.customer_id);
  db.run("update actions set undone_at = datetime('now') where id = ?", actionId);
  logAction({ company_id: a.company_id, customer_id: a.customer_id, who: user || "Finance team", what: `Undid: ${a.what}` });
}

// Move a customer to another plan at a renewal. Price rises wait for the notice period.
async function scheduleMove(custId, planId, coupon, who, chosenByCustomer) {
  const cust = customer(custId), c = company(cust.company_id), to = plan(planId), t = simNow(c);
  if (!to || to.company_id !== c.id) throw new Error("Unknown plan");
  const s = snapshot(custId);
  const newBill = Math.round(P.planBill(to, to.items, s.projQty).cents * (coupon ? 0.7 : 1));
  const rise = newBill > s.projBill;
  let at = cust.period_end;
  // a price rise the company starts waits for the notice period; a change the customer picks does not
  if (rise && !chosenByCustomer) while (at - t < c.notice_days * DAY) at = addMonthUTC(at);
  let scheduleId = null, sch = null;
  const S = stripe(c.id);
  try {
    sch = await S.post("/v1/subscription_schedules", { from_subscription: cust.stripe_subscription }, `Hold ${cust.name}'s plan in a schedule`);
    const cur = sch.phases[0];
    const newItems = [...(to.stripe_base_price ? [{ price: to.stripe_base_price, quantity: 1 }] : []), ...to.items.map((i) => ({ price: i.stripe_price }))];
    await S.post(`/v1/subscription_schedules/${sch.id}`, {
      end_behavior: "release",
      phases: [
        { items: cur.items.map((i) => ({ price: typeof i.price === "string" ? i.price : i.price.id, ...(i.quantity ? { quantity: i.quantity } : {}) })), start_date: cur.start_date, end_date: at },
        { items: newItems, ...(coupon ? { discounts: [{ coupon: c.stripe.coupon }] } : {}), metadata: { mg_plan: to.id } },
      ],
    }, `Move ${cust.name} to ${to.name} on ${P.day(at)}`);
    scheduleId = sch.id;
  } catch (e) {
    // give the subscription back, so UnitIQ can change it itself at the renewal
    if (sch && !scheduleId) { try { await S.post(`/v1/subscription_schedules/${sch.id}/release`, {}, "Release the unused schedule"); } catch {} }
    logAction({ company_id: c.id, customer_id: cust.id, what: `Stripe would not take the schedule (${e.message.slice(0, 140)}). UnitIQ will make the change itself on ${P.day(at)}.` });
  }
  db.run("update customers set pending = ? where id = ?", JSON.stringify({ plan_id: to.id, coupon: !!coupon, at, schedule: scheduleId }), cust.id);
  const samePlan = to.id === cust.plan_id;
  const changes = samePlan ? custItems(cust, to).filter((i) => i.older).map((i) => { const now = to.items.find((x) => x.item_id === i.item_id); return `${P.pl(i.item_unit)} ${P.cents(i.unit_cents)} to ${P.cents(now.unit_cents)} each`; }).join(", ") : "";
  logAction({ company_id: c.id, customer_id: cust.id, who: who || "Finance team", what: samePlan ? `Today's ${to.name} prices on ${P.day(at)} (${changes})` : `Move to ${to.name}${coupon ? ", 30% off for 12 months" : ""} on ${P.day(at)} (from ${(plan(cust.plan_id) || {}).name})`, saves: samePlan ? 0 : Math.max(0, s.projBill - newBill), stripe_id: scheduleId, undo: scheduleId ? { kind: "releaseSchedule", id: scheduleId } : { kind: "pending" }, notice_days: rise && !chosenByCustomer ? Math.floor((at - t) / DAY) : null });
  const pace = `At your current pace that is about ${P.money(newBill)} a month, against ${P.money(s.projBill)} now.`;
  notice(c.id, cust.id, chosenByCustomer ? "plan_choice" : "plan_change", chosenByCustomer ? `${cust.name} chose ${to.name} from ${P.day(at)}` : `${cust.name}: ${samePlan ? "today's prices" : to.name} from ${P.day(at)}`, `${pace.replace("your current pace", "their current pace")} Profit from then: about ${P.money(newBill - s.projCost)} a month instead of ${P.money(s.projBill - s.projCost)} today, at the same use. Notice email sent.`, `#/c/${c.id}/cust/${cust.id}`);
  if (samePlan) mail(cust, `Your ${to.name} prices change on ${P.day(at)}`, `From ${P.day(at)} your ${to.name} plan moves to today's prices: ${changes}. ${pace} You can choose another plan from your billing page before then.`, { k: "prices", plan: to.name, date: at, changes, nb: newBill, ob: s.projBill });
  else mail(cust, `Your plan changes on ${P.day(at)}`, `From ${P.day(at)} you move to ${to.name}${coupon ? " with 30% off for 12 months" : ""}. ${pace} You can choose another plan from your billing page before then.`, { k: "move", plan: to.name, date: at, coupon: !!coupon, nb: newBill, ob: s.projBill });
}
async function completeMove(cust, sub) {
  const to = plan(cust.pending.plan_id);
  if (!cust.pending.schedule) {
    // Stripe did not take the schedule: make the switch now, at the start of the new period
    const items = (sub || (await refreshPeriod(cust.id))).items.data;
    await swapItems(cust, to, "none", cust.pending.coupon, items);
  }
  const samePlan = cust.plan_id === to.id;
  db.run("update customers set plan_id = ?, pending = null where id = ?", to.id, cust.id);
  setPriceIds(cust.id, to);
  logAction({ company_id: cust.company_id, customer_id: cust.id, what: samePlan ? `Now on today's ${to.name} prices` : `Now on ${to.name}` });
}
async function swapItems(cust, to, proration, coupon, current) {
  const c = company(cust.company_id), S = stripe(c.id);
  const cur = current || (await S.get(`/v1/subscriptions/${cust.stripe_subscription}`, null, "Read subscription items")).items.data;
  const lic = cur.filter((i) => i.price.recurring.usage_type === "licensed"), met = cur.filter((i) => i.price.recurring.usage_type === "metered");
  const body = [];
  // fixed fee
  if (to.stripe_base_price) body.push(lic[0] ? { id: lic[0].id, price: to.stripe_base_price } : { price: to.stripe_base_price, quantity: 1 });
  else if (lic[0]) body.push({ id: lic[0].id, deleted: true });
  // metered items, matched by meter
  for (const pi of to.items) {
    const same = met.find((m) => m.price.recurring.meter === pi.stripe_meter);
    body.push(same ? { id: same.id, price: pi.stripe_price } : { price: pi.stripe_price });
  }
  for (const m of met) if (!to.items.some((pi) => pi.stripe_meter === m.price.recurring.meter)) body.push({ id: m.id, deleted: true });
  await S.post(`/v1/subscriptions/${cust.stripe_subscription}`, { items: body, proration_behavior: proration, metadata: { mg_plan: to.id }, ...(coupon ? { discounts: [{ coupon: c.stripe.coupon }] } : {}) }, `Switch ${cust.name} to ${to.name}`);
}
async function upgradeNow(custId, planId, who) {
  const cust = customer(custId), to = plan(planId), from = plan(cust.plan_id);
  if (!to || !to.open || to.company_id !== cust.company_id) throw new Error("That plan is not available");
  const before = profitNow(custId);
  try { await stripe(cust.company_id).post(`/v1/customers/${cust.stripe_customer}`, { name: cust.name, address: addressFor(cust.country) }, `Check ${cust.name}'s billing address`); } catch { /* the upgrade itself reports any real problem */ }
  if (cust.pending && cust.pending.schedule) await stripe(cust.company_id).post(`/v1/subscription_schedules/${cust.pending.schedule}/release`, {}, "Cancel the earlier scheduled change");
  await swapItems(cust, to, "always_invoice");
  db.run("update customers set plan_id = ?, pending = null where id = ?", to.id, cust.id);
  // the upgrade invoice Stripe raised and charged to the card on file
  let inv = null;
  try {
    const l = await stripe(cust.company_id).get("/v1/invoices", { customer: cust.stripe_customer, limit: 1 }, `Read ${cust.name}'s upgrade invoice`); inv = l.data && l.data[0];
    if (inv && inv.status === "open" && !db.setting(`retry_${inv.id}`, null)) { await retryInvoice(customer(custId), inv); inv = await stripe(cust.company_id).get(`/v1/invoices/${inv.id}`, null, `Read ${cust.name}'s upgrade invoice again`); }
    if (inv) mirrorInvoice(inv);
  } catch { inv = null; }
  const paid = inv ? inv.amount_paid || (inv.status === "paid" ? inv.total : 0) : 0;
  setPriceIds(cust.id, to);
  const after = profitNow(custId);
  logAction({ company_id: cust.company_id, customer_id: cust.id, who: who || cust.name, what: `Upgraded from ${from.name} to ${to.name}. Starts now; the difference for the rest of the period is charged today.`, saves: Math.max(0, before.bill - after.bill) });
  notice(cust.company_id, cust.id, "plan_choice", `${cust.name} upgraded to ${to.name}`, `${inv ? `Stripe invoice ${inv.number || inv.id} for ${P.money(inv.total)}: ${inv.status === "paid" ? "paid by card" : inv.status}. ` : "Charged the difference for the rest of this period. "}${profitLine(before, profitNow(custId))}`, `#/c/${cust.company_id}/cust/${cust.id}`);
  mail(cust, `You're on ${to.name}`, "Your change starts now. You were charged the difference for the days left in this period.", { k: "upgraded", plan: to.name });
  return { plan: to.name, paid, total: inv ? inv.total : 0, status: inv ? inv.status : null, number: inv ? inv.number : null, url: inv ? inv.hosted_invoice_url : null };
}
async function sendSuggestion(custId, who, auto) {
  const s = snapshot(custId), cust = customer(custId), d = s.decision;
  if (!d.move) throw new Error("No suggestion for this customer right now");
  if (d.move.kind === "retire") return scheduleMove(custId, d.move.plan_id, true, who);
  db.run("update customers set suggested = ? where id = ?", JSON.stringify({ plan_id: d.move.plan_id, at: s.now }), custId);
  logAction({ company_id: cust.company_id, customer_id: cust.id, who: who || "Finance team", what: `${auto ? "Sent automatically: " : "Suggested "}${d.move.planName}. ${d.reason}` });
  mail(cust, `${d.move.planName} would cost you less`, `${d.reason} Switch from your billing page, or keep your plan. Nothing changes unless you choose it.`, { k: "suggest", plan: d.move.planName, amt: d.move.saves ? s.projBill - d.move.saves : null, now: s.projBill });
}

// Rules that run by themselves after each simulated day (unless the company paused them).
async function autoRules(cid) {
  const c = company(cid);
  if (c.paused) return;
  for (const r of db.all("select id from customers where company_id = ? and status = 'active' and stripe_subscription is not null", cid)) {
    const s = snapshot(r.id), cust = customer(r.id), d = s.decision;
    if (d.status === "Losing money" && !db.get("select 1 from notices where customer_id = ? and kind = 'losing_money' and sim_at >= ?", cust.id, cust.period_start))
      notice(c.id, cust.id, "losing_money", `${cust.name} is losing you money`, d.reason || "", `#/c/${c.id}/cust/${cust.id}`);
    if (!d.move || d.move.kind !== "cheaper" || cust.pending) continue;
    if (cust.pref_auto && c.rules.keepCheapest) { await scheduleMove(cust.id, d.move.plan_id, false, "UnitIQ (customer asked to stay on the cheapest plan)"); continue; }
    const recent = cust.suggested && s.now - cust.suggested.at < 30 * DAY;
    if (!recent && cust.pref_tell && (c.suggest_mode === "save" || c.suggest_mode === "all") && d.move.saves >= c.min_saving_cents) await sendSuggestion(cust.id, "UnitIQ", true);
  }
}

// Best-plan check, just before a period closes: if overage made the bill bigger than another plan
// would have been, the difference comes back as a credit on the closing invoice.
async function bestPlanCheck(custId) {
  const cust = customer(custId), c = company(cust.company_id);
  if (c.paused || !c.rules.bestPlan || cust.status !== "active") return;
  // once per period, even if a period close is retried
  if (db.get("select 1 from actions where customer_id = ? and what like '%credit: Best-plan check%' and undone_at is null and sim_at >= ?", cust.id, cust.period_start)) return;
  const q = snapshotQuick(cust);
  let best = null;
  for (const p of plans(c.id)) { if (!p.open || p.id === cust.plan_id) continue; const b = P.planBill(p, p.items, q.qty).cents; if (!best || b < best.cents) best = { p, cents: b }; }
  if (!best) return;
  const over = q.bill - (plan(cust.plan_id).base_cents || 0);
  const diff = Math.min(q.bill - best.cents, over);
  if (diff >= c.min_saving_cents) {
    await addCredit(cust.id, diff, `Best-plan check: ${best.p.name} would have cost ${P.money(best.cents)} this period`, "UnitIQ", { reasonMeta: { k: "rb", plan: best.p.name, amt: best.cents } });
    notice(c.id, cust.id, "credit", `Best-plan credit for ${cust.name}: ${P.money(diff)}`, `${best.p.name} would have cost less this period, so the difference comes off the closing invoice.`, `#/c/${c.id}/cust/${cust.id}`);
  }
}

function setPrefs(custId, body, who) {
  const cust = customer(custId), changes = [];
  if (body.tell !== undefined) { db.run("update customers set pref_tell = ? where id = ?", body.tell ? 1 : 0, custId); changes.push(`cheaper plan emails ${body.tell ? "on" : "off"}`); }
  if (body.auto !== undefined) { db.run("update customers set pref_auto = ? where id = ?", body.auto ? 1 : 0, custId); changes.push(`keep me on the cheapest plan ${body.auto ? "on" : "off"}`); }
  if (body.economy !== undefined) { db.run("update customers set economy = ? where id = ?", body.economy ? 1 : 0, custId); changes.push(`economy mode ${body.economy ? "on" : "off"}`); }
  if (body.cap_cents !== undefined) { const v = body.cap_cents ? Math.round(Number(body.cap_cents)) : null; db.run("update customers set cap_cents = ? where id = ?", v, custId); changes.push(v ? `spending cap ${P.money(v)}` : "no spending cap"); }
  if (changes.length) {
    logAction({ company_id: cust.company_id, customer_id: custId, who: who || cust.name, what: `Settings: ${changes.join(", ")}` });
    // the company hears about it at once, with what it means for its profit
    const s = snapshot(custId), d = s.decision, profit = s.projBill - s.projCost, bits = [];
    if (body.auto && d.move && d.move.kind === "cheaper") bits.push(`${d.move.planName} fits them better, so they move at renewal: about ${P.money(d.move.saves)} less billed a month, profit about ${P.money(profit - d.move.saves)} instead of ${P.money(profit)}.`);
    else if (body.auto) bits.push("No cheaper plan fits today, so nothing changes yet.");
    if (body.economy !== undefined) bits.push(body.economy ? "New work uses the cheaper model, so the cost to serve goes down from now on." : "New work goes back to the standard model.");
    if (body.cap_cents !== undefined && body.cap_cents) bits.push(`New work waits once this period's bill reaches ${P.money(Math.round(Number(body.cap_cents)))}. At their pace the bill would be ${P.money(s.projBill)}.`);
    bits.push(`Projected this period: bill ${P.money(s.projBill)}, cost ${P.money(s.projCost)}, profit ${P.money(profit)}.`);
    notice(cust.company_id, custId, "settings", `${cust.name} changed a setting: ${changes.join(", ")}`, bits.join(" "), `#/c/${cust.company_id}/cust/${custId}`);
  }
}

// ---------- credit packs: the customer pays now by card, the credit comes off later usage ----------
function packsFor(custId) {
  const cust = customer(custId), p = plan(cust.plan_id);
  if (!p.items.length) return [];
  return [[1000, 0], [2500, 5], [5000, 10]].map(([paid, bonus], i) => ({ i, paid, bonus, credit: Math.round(paid * (1 + bonus / 100)) }));
}
async function buyPack(custId, i, origin, langPath) {
  const cust = customer(custId), pk = packsFor(custId)[Number(i)];
  if (!pk) throw new Error("Pick a pack");
  if (!cust.stripe_customer) throw new Error("This customer is not in Stripe yet");
  const ses = await stripe(cust.company_id).post("/v1/checkout/sessions", {
    mode: "payment", customer: cust.stripe_customer,
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: pk.paid, product_data: { name: `Usage credit: ${P.money(pk.credit)}${pk.bonus ? ` (${pk.bonus}% extra)` : ""}` } } }],
    metadata: { mg_customer: cust.id, mg_pack: pk.i }, payment_intent_data: { metadata: { mg_customer: cust.id, mg_pack: pk.i } },
    success_url: `${origin}/paid?session={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/#/me/${cust.id}/pricing`,
  }, `Checkout: ${cust.name} buys ${P.money(pk.credit)} of credit for ${P.money(pk.paid)}`);
  db.run("insert into packs(session_id, company_id, customer_id, paid_cents, credit_cents) values(?,?,?,?,?)", ses.id, cust.company_id, cust.id, pk.paid, pk.credit);
  return { url: ses.url };
}
async function finishPack(sessionId) {
  const pk = db.get("select * from packs where session_id = ?", sessionId);
  if (!pk) throw new Error("Unknown payment");
  if (pk.done) return { customer_id: pk.customer_id, credit: pk.credit_cents, paid: pk.paid_cents, already: true };
  const ses = await stripe(pk.company_id).get(`/v1/checkout/sessions/${sessionId}`, null, "Read the finished payment");
  if (ses.status !== "complete" || (ses.payment_status && ses.payment_status !== "paid")) throw new Error("The payment is not finished yet");
  db.run("update packs set done = 1 where session_id = ?", sessionId);
  const cust = customer(pk.customer_id), before = profitNow(cust.id);
  await addCredit(cust.id, pk.credit_cents, `Credit pack: ${P.money(pk.paid_cents)} paid by card`, cust.name, { paid: true, quiet: true, saved: pk.credit_cents - pk.paid_cents });
  mail(cust, `Payment received: ${P.money(pk.credit_cents)} of credit`, `Thanks. You paid ${P.money(pk.paid_cents)} by card and ${P.money(pk.credit_cents)} of credit is on your account. It comes off your usage on the next invoice.`, { k: "pack", paid: pk.paid_cents, amt: pk.credit_cents });
  notice(cust.company_id, cust.id, "pack", `${cust.name} bought ${P.money(pk.credit_cents)} of credit`, `Paid ${P.money(pk.paid_cents)} by card through Stripe Checkout, collected today. ${pk.credit_cents > pk.paid_cents ? `The ${P.money(pk.credit_cents - pk.paid_cents)} extra is the only cost of the pack. ` : ""}Projected this period: bill ${P.money(before.bill)}, cost ${P.money(before.cost)}, profit ${P.money(before.profit)}; the prepaid credit covers the next ${P.money(pk.credit_cents)} of usage.`, `#/c/${cust.company_id}/cust/${cust.id}`);
  return { customer_id: cust.id, credit: pk.credit_cents, paid: pk.paid_cents };
}
// Starting usage for a demo customer: one usage record per item, sent to Stripe as one meter event each.
async function seedUsage(custId, itemKey, qty) {
  const cust = customer(custId), c = company(cust.company_id), it = items(c.id).find((x) => x.key === itemKey);
  if (!it || !(qty > 0)) return;
  const rec = it.recipe || {}, jobs = rec.qty ? qty / Math.max(0.1, rec.qty.mean) : qty, res = {};
  for (const [kind, spec] of Object.entries(rec.resources || {})) { const v = spec.mean * (spec.chance === undefined ? 1 : spec.chance) * (spec.perUnit === false ? jobs : qty); res[kind] = /tokens|chars/.test(kind) ? Math.round(v) : +v.toFixed(2); }
  const ts = Math.max(simNow(c), cust.period_start || 0);
  // one record stands for many requests: the count is kept in ref, for the requests map
  const ev = insertEvent(cust, { item_id: it.id, quantity: qty, resources: res, success: true, ts, source: "simulator", ref: `seed:${Math.max(1, Math.round(jobs))}` });
  await sendMeter(cust, it, qty, ts, `mg_seed_${ev.id}`);
  db.run("update usage_events set meter_sent = 1 where id = ?", ev.id);
}

// Usage warnings straight away (Stripe's own alerts can arrive later; the same warning is never sent twice).
function warnNow(custId) {
  const cus = customer(custId), s = snapshot(custId);
  for (const pi of plan(cus.plan_id).items) {
    if (!(pi.included > 0)) continue;
    const used = s.qty[pi.item_id] || 0, pct = [100, 90, 75].find((l) => used >= Math.ceil((pi.included * l) / 100));
    if (!pct) continue;
    const warned = (customer(custId).warned || []).filter((w) => w.period === cus.period_start);
    if (warned.some((w) => w.item_id === pi.item_id && w.pct >= pct)) continue;
    for (const l of [75, 90, 100]) if (l <= pct && !warned.some((w) => w.item_id === pi.item_id && w.pct === l)) warned.push({ pct: l, period: cus.period_start, item_id: pi.item_id, item: pi.item_name });
    db.run("update customers set warned = ? where id = ?", JSON.stringify(warned), cus.id);
    mail(cus, `You've used ${pct}% of your included ${P.pl(pi.item_unit)}`, `About ${P.fmt(Math.round(s.projQty[pi.item_id] || 0))} by ${P.day(s.periodEnd)} at this pace. Nothing will stop: extra ${P.pl(pi.item_unit)} are ${P.cents(pi.unit_cents)} each. You can upgrade, buy credit or set a spending cap from your billing page.`, { k: "warn", pct, unit: pi.item_unit, n: Math.round(s.projQty[pi.item_id] || 0), date: s.periodEnd, price: pi.unit_cents });
    if (pct >= 100) notice(cus.company_id, cus.id, "usage_limit", `${cus.name} used all their included ${P.pl(pi.item_unit)}`, `Extra use is billed at ${P.cents(pi.unit_cents)} each. They were emailed.`, `#/c/${cus.company_id}/cust/${cus.id}`);
  }
}

// ---------- customers ----------
async function addCustomer(cid, b, who) {
  const c = company(cid), p = plan(Number(b.plan_id));
  if (!p || p.company_id !== cid || (!p.open && who !== "setup")) throw new Error("Pick an open plan");
  if (!b.name || !/^[^@\s]+@[^@\s]+$/.test(b.email || "")) throw new Error("Enter a name and an email");
  if (db.get("select id from customers where company_id = ? and lower(email) = lower(?)", cid, b.email)) throw new Error("A customer with that email already exists");
  const id = Number(db.run("insert into customers(company_id, name, email, country, plan_id, profile, card, status) values(?,?,?,?,?,?,?, 'active')",
    cid, b.name, b.email, b.country || null, p.id, JSON.stringify(b.profile || { daily: {} }), b.card === "fail" ? "fail" : "ok").lastInsertRowid);
  if (b.password) require("./auth").createUser({ email: b.email, name: b.name, password: b.password, role: "customer", company_id: cid, customer_id: id });
  await createStripeCustomer(id, b.card);
  logAction({ company_id: cid, customer_id: id, who: who || "Finance team", what: `Added on ${p.name}` });
  return customer(id);
}

// Public sign-up: a Stripe Checkout page, then an account for the new customer.
async function signup(slug, b, origin) {
  const c = companyBySlug(slug); if (!c) throw new Error("No such company");
  const p = plan(Number(b.plan_id)); if (!p || p.company_id !== c.id || !p.open) throw new Error("Pick a plan");
  if (!b.name || !/^[^@\s]+@[^@\s]+$/.test(b.email || "")) throw new Error("Enter your name and email");
  if (String(b.password || "").length < 8) throw new Error("Choose a password of at least 8 characters");
  if (db.get("select id from users where email = ?", String(b.email).toLowerCase())) throw new Error("That email already has an account. Log in instead.");
  const S = stripe(c.id), clock = await clockFor(c);
  const sc = await S.post("/v1/customers", { name: b.name, email: b.email, test_clock: clock, metadata: { mg_company: c.slug } }, `New sign-up: ${b.name}`);
  const id = Number(db.run("insert into customers(company_id, name, email, country, plan_id, stripe_customer, stripe_clock, status, profile) values(?,?,?,?,?,?,?, 'pending_checkout', ?)",
    c.id, b.name, b.email, b.country || null, p.id, sc.id, clock, JSON.stringify({ daily: Object.fromEntries(p.items.map((i) => [i.item_key, 1])) })).lastInsertRowid);
  const line_items = [...(p.stripe_base_price ? [{ price: p.stripe_base_price, quantity: 1 }] : []), ...p.items.map((i) => ({ price: i.stripe_price }))];
  const ses = await S.post("/v1/checkout/sessions", { mode: "subscription", customer: sc.id, line_items, billing_address_collection: "required", customer_update: { address: "auto", name: "auto" }, subscription_data: { metadata: { mg_plan: p.id, mg_customer: id } },
    success_url: `${origin}/welcome?session={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/join/${c.slug}` }, `Checkout for ${p.name}`);
  db.run("insert into signups(session_id, company_id, plan_id, customer_id, email, name, pass_hash) values(?,?,?,?,?,?,?)", ses.id, c.id, p.id, id, b.email.toLowerCase(), b.name, require("./auth").hashPassword(b.password));
  return { url: ses.url };
}
async function finishSignup(sessionId) {
  const su = db.get("select * from signups where session_id = ?", sessionId);
  if (!su) throw new Error("Unknown sign-up");
  if (su.done) return { customer_id: su.customer_id, email: su.email };
  const ses = await stripe(su.company_id).get(`/v1/checkout/sessions/${sessionId}`, null, "Read the finished checkout");
  if (ses.status !== "complete") throw new Error("Checkout is not finished yet");
  const sub = await stripe(su.company_id).get(`/v1/subscriptions/${ses.subscription}`, null, "Read the new subscription");
  const per = periodOf(sub);
  db.run("update customers set stripe_subscription = ?, period_start = ?, period_end = ?, status = 'active' where id = ?", sub.id, per.start, per.end, su.customer_id);
  const uid = db.get("select id from users where email = ?", su.email);
  if (!uid) db.run("insert into users(email, name, pass_hash, role, company_id, customer_id) values(?,?,?,?,?,?)", su.email, su.name, su.pass_hash, "customer", su.company_id, su.customer_id);
  db.run("update signups set done = 1 where session_id = ?", sessionId);
  const cust = customer(su.customer_id), p = plan(su.plan_id);
  await ensureAlerts(cust.id);
  logAction({ company_id: su.company_id, customer_id: cust.id, who: cust.name, what: `Signed up on ${p.name} through Checkout` });
  mail(cust, "Welcome", `You're on ${p.name}. ${p.items.map((i) => `${i.included ? `${P.fmt(i.included)} ${P.pl(i.item_unit)} included, then ` : ""}${P.cents(i.unit_cents)} per ${i.item_unit}`).join(". ")}. We warn you before you run out, and nothing stops mid-month.`, { k: "welcome", plan: p.name, items: p.items.map((i) => ({ inc: i.included, unit: i.item_unit, price: i.unit_cents })) });
  return { customer_id: cust.id, email: su.email };
}
async function portal(custId, origin) {
  const cust = customer(custId);
  return stripe(cust.company_id).post("/v1/billing_portal/sessions", { customer: cust.stripe_customer, configuration: db.setting(`portal_config_${MODE()}`), return_url: `${origin}/#/me/${cust.id}` }, "Open the Stripe customer portal");
}

// ---------- pricing tools ----------
function priceUnitReport(cid, days = 30) {
  const c = company(cid), t = simNow(c), from = t - days * DAY, ps = plans(cid), rc = rates(cid);
  const avgCharge = db.get("select avg(total) a from invoices where company_id = ? and total > 0 and created >= ?", cid, from - 60 * DAY).a || 2000;
  return items(cid).map((it) => {
    const events = db.all("select quantity, cost_cents, success, resources, tier from usage_events where item_id = ? and ts >= ?", it.id, from);
    const monthly = db.all("select customer_id, sum(quantity) q from usage_events where item_id = ? and ts >= ? and success = 1 group by customer_id", it.id, from).map((r) => r.q * (30 / days));
    return P.priceUnit({ item: { id: it.id, key: it.key, name: it.name, unit: it.unit }, events, company: c, plans: ps, rates: rc, avgChargeCents: avgCharge, monthlyByCustomer: monthly });
  });
}

// New price for one item on one plan. New sign-ups get it at once; current customers keep their
// price until they are moved at a renewal, with notice.
async function setItemPrice(cid, planId, itemId, unitCents, who) {
  const c = company(cid), p = plan(planId), pi = p && p.items.find((i) => i.item_id === Number(itemId));
  if (!pi || p.company_id !== cid) throw new Error("Unknown plan or item");
  unitCents = Number(unitCents);
  if (!(unitCents > 0)) throw new Error("Enter a price above zero");
  const old = pi.unit_cents;
  if (Math.abs(old - unitCents) < 1e-9) throw new Error(`${p.name} already charges ${P.cents(unitCents)} per ${pi.item_unit}`);
  const id = await createItemPrice(c, p, pi, unitCents);
  logAction({ company_id: cid, who: who || "Finance team", what: `${p.name}: ${pi.item_name} now ${P.cents(unitCents)} per ${pi.item_unit} for new sign-ups (was ${P.cents(old)})`, stripe_id: id });
  return { stripe_price: id };
}
async function moveToCurrentPrices(cid, planId, who) {
  const p = plan(planId);
  let n = 0;
  for (const cust of olderPriceCustomers(cid, p)) { await scheduleMove(cust.id, planId, false, who); n++; }
  return { moved: n };
}
// Customers on this plan who still pay an older price for something
function olderPriceCustomers(cid, p) {
  return db.all("select id from customers where company_id = ? and plan_id = ? and status = 'active' and pending is null", cid, p.id).map((r) => customer(r.id))
    .filter((cust) => custItems(cust, p).some((i) => i.older));
}
// Replay this period's pace under a changed plan.
function planTest(cid, planId, change) {
  const p = plan(planId); if (!p || p.company_id !== cid) throw new Error("Unknown plan");
  const changed = { ...p, base_cents: change.base_cents !== undefined && change.base_cents !== "" ? Number(change.base_cents) : p.base_cents,
    items: p.items.map((i) => { const ch = (change.items || {})[i.item_id] || {}; return { ...i, unit_cents: ch.unit_cents !== undefined && ch.unit_cents !== "" ? Number(ch.unit_cents) : i.unit_cents, included: ch.included !== undefined && ch.included !== "" ? Number(ch.included) : i.included }; }) };
  const rows = db.all("select id from customers where company_id = ? and plan_id = ? and status != 'pending_checkout'", cid, planId).map((r) => {
    const s = snapshot(r.id);
    const after = P.planBill(changed, changed.items, s.projQty).cents;
    return { id: s.id, name: s.name, before: s.projBill, after, cost: s.projCost, profitBefore: s.projBill - s.projCost, profitAfter: after - s.projCost };
  });
  const tot = (k) => rows.reduce((a, r) => a + r[k], 0);
  return { plan: { id: p.id, name: p.name }, rows, totals: { before: tot("before"), after: tot("after"), cost: tot("cost"), profitBefore: tot("profitBefore"), profitAfter: tot("profitAfter") } };
}

// Provider invoice check: compare what the provider billed with what the rate card says, and
// work out the rate this company really pays.
function providerCheck(cid, b) {
  const c = company(cid), t = simNow(c), days = Number(b.days || 30), from = t - days * DAY;
  const r = db.get("select * from rate_card where id = ? and company_id = ?", b.rate_id, cid);
  if (!r) throw new Error("Unknown rate");
  let used = 0;
  for (const e of db.all("select resources, tier from usage_events where company_id = ? and ts >= ?", cid, from)) {
    const res = J(e.resources, {});
    if (res[r.kind] && (e.tier === r.tier || (r.tier === "standard" && !db.get("select 1 from rate_card where company_id = ? and kind = ? and tier = ?", cid, r.kind, e.tier)))) used += res[r.kind];
  }
  const ours = (used / r.per) * r.cents;
  const invoice = Math.round(Number(b.invoice_dollars) * 100);
  if (!(invoice > 0)) throw new Error("Enter the provider's invoice amount");
  const newRate = used > 0 ? (invoice / used) * r.per : null;
  db.run("insert into provider_checks(company_id, kind, tier, period_label, invoice_cents, our_cents, used, new_rate) values(?,?,?,?,?,?,?,?)", cid, r.kind, r.tier, `last ${days} days`, invoice, ours, used, newRate);
  return { rate: r, used, ours, invoice, newRate, diffPct: ours > 0 ? Math.round(((invoice - ours) / ours) * 100) : null };
}
function setRate(cid, rateId, centsPer, recompute, who) {
  const r = db.get("select * from rate_card where id = ? and company_id = ?", rateId, cid);
  if (!r) throw new Error("Unknown rate");
  let v = Number(centsPer); if (!(v >= 0)) throw new Error("Enter a cost of zero or more");
  v = Number(v.toPrecision(6)); // an invoice check gives long decimals: keep 6 significant figures
  db.run("update rate_card set cents = ? where id = ?", v, rateId);
  let n = 0;
  if (recompute) {
    const rc = rates(cid);
    for (const e of db.all("select id, resources, tier from usage_events where company_id = ?", cid)) {
      if (!(r.kind in J(e.resources, {}))) continue;
      db.run("update usage_events set cost_cents = ? where id = ?", P.costOf(J(e.resources, {}), e.tier, rc).cents, e.id); n++;
    }
  }
  logAction({ company_id: cid, who: who || "Finance team", what: `${r.label}${r.tier !== "standard" ? ` (${r.tier})` : ""}: cost set to ${P.cents(v)} per ${P.fmt(r.per)} ${r.unit_label} (was ${P.cents(r.cents)})${recompute ? `; ${n} past usage records recalculated` : ""}` });
  return { recalculated: n };
}

// ---------- invoices, reconciliation and UnitIQ's own fee ----------
function mirrorInvoice(inv) {
  const cust = customerByStripe(inv.customer);
  const credits = (inv.total_pretax_credit_amounts || []).reduce((a, x) => a + x.amount, 0), discount = (inv.total_discount_amounts || []).reduce((a, x) => a + x.amount, 0);
  db.run(`insert into invoices(stripe_id, company_id, customer_id, number, status, billing_reason, subtotal, total, credits, discount, created, period_start, period_end, lines, url)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(stripe_id) do update set status = excluded.status, subtotal = excluded.subtotal, total = excluded.total, credits = excluded.credits, discount = excluded.discount, lines = excluded.lines, number = excluded.number, url = excluded.url`,
    inv.id, cust ? cust.company_id : null, cust ? cust.id : null, inv.number, inv.status, inv.billing_reason, inv.subtotal, inv.total, credits, discount, inv.created, inv.period_start, inv.period_end,
    JSON.stringify((inv.lines && inv.lines.data || []).map((l) => ({ amount: l.amount, desc: l.description, qty: l.quantity, period: l.period, price: (l.pricing && l.pricing.price_details && l.pricing.price_details.price) || (l.price && l.price.id) || null }))), inv.hosted_invoice_url);
}
async function reconcile(cid) {
  const custs = db.all("select id from customers where company_id = ? and stripe_customer is not null", cid).map((r) => customer(r.id));
  for (const cust of custs) {
    const list = await stripe(cid).get("/v1/invoices", { customer: cust.stripe_customer, limit: 12 }, `List ${cust.name}'s invoices`);
    for (const inv of list.data) if (inv.status !== "draft") mirrorInvoice(inv);
  }
  const priceMap = {};
  for (const p of db.all("select * from plans where company_id = ?", cid)) if (p.stripe_base_price) priceMap[p.stripe_base_price] = { kind: "base", plan: p };
  for (const pi of db.all("select pi.*, i.unit from plan_items pi join items i on i.id = pi.item_id where i.company_id = ?", cid)) if (pi.stripe_price) priceMap[pi.stripe_price] = { kind: "metered", pi };
  // earlier prices for the same plan item keep their own rate
  for (const pr of db.all("select pr.* from prices pr join items i on i.id = pr.item_id where i.company_id = ?", cid)) if (!priceMap[pr.stripe_id]) priceMap[pr.stripe_id] = { kind: "metered", pi: { item_id: pr.item_id, included: pr.included, unit_cents: pr.unit_cents } };
  const rows = [];
  for (const inv of db.all("select * from invoices where company_id = ? order by created desc limit 200", cid)) {
    let ours = 0, unknown = 0;
    for (const l of J(inv.lines, [])) {
      const m = priceMap[l.price];
      if (!m) { ours += l.amount; unknown++; continue; }
      if (m.kind === "base" || !l.period || l.amount < 0) { ours += l.amount; continue; }
      const q = db.get("select coalesce(sum(quantity),0) q from usage_events where customer_id = ? and item_id = ? and success = 1 and ts >= ? and ts < ?", inv.customer_id, m.pi.item_id, l.period.start, l.period.end).q;
      const qq = Math.round(q * 1e4) / 1e4; // sums of decimal quantities: drop float noise before rounding to cents
      ours += Math.round(Math.max(0, qq - (m.pi.included || 0)) * m.pi.unit_cents);
    }
    rows.push({ id: inv.stripe_id, customer: (customer(inv.customer_id) || {}).name, customer_id: inv.customer_id, number: inv.number, status: inv.status, created: inv.created, stripe: inv.subtotal, ours, diff: inv.subtotal - ours, credits: inv.credits, discount: inv.discount, total: inv.total, url: inv.url, reason: inv.billing_reason });
  }
  return rows;
}

function feeSettings(c) {
  const d = db.setting("fee", { rate: 1, floor_cents: 2900, cap_cents: 99900 });
  return { rate: c.fee_rate ?? d.rate, floor_cents: c.fee_floor_cents ?? d.floor_cents, cap_cents: c.fee_cap_cents ?? d.cap_cents };
}
function feesFor(cid) {
  const c = company(cid), f = feeSettings(c);
  const months = db.all("select strftime('%Y-%m', created, 'unixepoch') m, sum(total) billed, count(*) n from invoices where company_id = ? and status = 'paid' group by m order by m desc", cid);
  return months.map((m) => {
    const fee = m.billed > 0 ? Math.min(f.cap_cents, Math.max(f.floor_cents, Math.round((m.billed * f.rate) / 100))) : 0;
    const inv = db.get("select * from fee_invoices where company_id = ? and period_label = ?", cid, m.m);
    return { month: m.m, billed: m.billed, invoices: m.n, fee, invoiced: inv || null };
  });
}
async function billFee(cid, month) {
  const c = company(cid), row = feesFor(cid).find((x) => x.month === month);
  if (!row || !row.fee) throw new Error("Nothing to bill for that month");
  if (row.invoiced) throw new Error("Already invoiced");
  const S = stripe(null), st = c.stripe;
  if (!st.feeCustomer) {
    const cus = await S.post("/v1/customers", { name: `${c.name} (UnitIQ fee)`, email: `billing+${c.slug}@example.com`, metadata: { mg_fee_for: c.slug } }, `UnitIQ bills ${c.name}`);
    const pm = await S.post("/v1/payment_methods/pm_card_visa/attach", { customer: cus.id }, "Save test card 4242");
    await S.post(`/v1/customers/${cus.id}`, { invoice_settings: { default_payment_method: pm.id } }, "Default card");
    st.feeCustomer = cus.id; db.run("update companies set stripe = ? where id = ?", JSON.stringify(st), cid);
  }
  const f = feeSettings(c);
  await S.post("/v1/invoiceitems", { customer: st.feeCustomer, amount: row.fee, currency: "usd", description: `UnitIQ fee for ${month}: ${f.rate}% of ${P.money(row.billed)} billed, $${f.floor_cents / 100} minimum, $${f.cap_cents / 100} cap` }, `Fee line for ${month}`);
  let inv = await S.post("/v1/invoices", { customer: st.feeCustomer, collection_method: "charge_automatically", auto_advance: "false", pending_invoice_items_behavior: "include", metadata: { mg_fee_month: month } }, `Fee invoice for ${month}`);
  inv = await S.post(`/v1/invoices/${inv.id}/finalize`, {}, "Finalize the fee invoice");
  try { inv = await S.post(`/v1/invoices/${inv.id}/pay`, {}, "Charge the fee"); } catch (e) { /* stays open */ }
  db.run("insert into fee_invoices(company_id, period_label, billed_cents, fee_cents, stripe_invoice, status, url) values(?,?,?,?,?,?,?)", cid, month, row.billed, row.fee, inv.id, inv.status, inv.hosted_invoice_url);
  logAction({ company_id: cid, who: "UnitIQ", what: `Fee invoice for ${month}: ${P.money(row.fee)} (${inv.status})`, stripe_id: inv.id });
  notice(cid, null, "fee", `UnitIQ fee for ${month}: ${P.money(row.fee)}`, `On ${P.money(row.billed)} billed through Stripe. Invoice ${inv.status}.`, null);
}
function adminOverview() {
  return db.all("select id from companies order by id").map((r) => {
    const o = overview(r.id), c = company(r.id), fees = feesFor(r.id);
    return { ...o.company, customers: o.customers.length, totals: o.totals, losing: o.customers.filter((x) => x.decision.status === "Losing money").length, feeLatest: fees[0] || null, fee: feeSettings(c), feeTotal: fees.reduce((a, f) => a + f.fee, 0) };
  });
}

// ---------- Stripe messages (webhooks and the events list) ----------
const WEBHOOK_TYPES = ["billing.alert.triggered", "invoice.paid", "invoice.payment_failed", "invoice.finalized", "customer.subscription.updated", "checkout.session.completed", "subscription_schedule.released"];
async function handleEvent(ev, via) {
  if (db.get("select 1 from stripe_events where id = ?", ev.id)) {
    db.run("insert or ignore into stripe_events(id, company_id, type, via, result) values(?,?,?,?,?)", ev.id + "_repeat_" + Date.now(), null, ev.type, via, "Repeat of an event already handled. Ignored");
    return "repeat";
  }
  const o = (ev.data && ev.data.object) || {};
  const cus = customerByStripe(o.customer || (o.alert && o.alert.usage_threshold && o.alert.usage_threshold.filters && o.alert.usage_threshold.filters[0] && o.alert.usage_threshold.filters[0].customer));
  let result = "Logged", cid = cus ? cus.company_id : null;
  if (ev.type.startsWith("invoice.") && o.id && cus) mirrorInvoice(o);
  if (ev.type === "billing.alert.triggered" && cus) {
    const meter = o.alert && o.alert.usage_threshold && o.alert.usage_threshold.meter;
    const pi = plan(cus.plan_id).items.find((i) => i.stripe_meter === meter);
    const gte = Number(o.alert.usage_threshold.gte);
    // which warning this is: 75, 90 or 100% of the allowance
    const pct = pi && pi.included ? [100, 90, 75].find((l) => Math.ceil((pi.included * l) / 100) === gte) || Math.round((gte / pi.included) * 100) : null;
    // UnitIQ checks its own count first: a late or old alert never sends a wrong email
    const used = pi ? snapshotQuick(cus).qty[pi.item_id] || 0 : 0;
    if (!pct) result = "Alert for an item not on this plan. Ignored";
    else if (used < gte) result = `${pct}% alert for ${cus.name} arrived, but this period's use is ${P.fmt(used)} of ${P.fmt(gte)}. No email sent`;
    else if ((cus.warned || []).some((w) => w.period === cus.period_start && w.item_id === pi.item_id && w.pct === pct)) result = `${cus.name} was already warned at ${pct}% this period`;
    else {
      const warned = (cus.warned || []).filter((w) => w.period === cus.period_start && !(w.item_id === pi.item_id && w.pct === pct));
      warned.push({ pct, period: cus.period_start, item_id: pi.item_id, item: pi.item_name });
      db.run("update customers set warned = ? where id = ?", JSON.stringify(warned), cus.id);
      const s = snapshot(cus.id);
      mail(cus, `You've used ${pct}% of your included ${P.pl(pi.item_unit)}`, `About ${P.fmt(Math.round(s.projQty[pi.item_id] || 0))} by ${P.day(s.periodEnd)} at this pace. Nothing will stop: extra ${P.pl(pi.item_unit)} are ${P.cents(pi.unit_cents)} each. You can upgrade${hasEconomy(cus.company_id) ? ", set a spending cap, or switch on economy mode" : " or set a spending cap"} from your billing page.`, { k: "warn", pct, unit: pi.item_unit, n: Math.round(s.projQty[pi.item_id] || 0), date: s.periodEnd, price: pi.unit_cents, econ: hasEconomy(cus.company_id) });
      result = `${pct}% warning sent to ${cus.name}`;
      if (pct >= 100) notice(cus.company_id, cus.id, "usage_limit", `${cus.name} used all their included ${P.pl(pi.item_unit)}`, `Extra use is billed at ${P.cents(pi.unit_cents)} each. They were emailed.`, `#/c/${cus.company_id}/cust/${cus.id}`);
    }
  } else if (ev.type === "invoice.paid" && cus) {
    if (cus.status === "past_due") db.run("update customers set status = 'active' where id = ?", cus.id);
    result = `${cus.name} paid ${P.money(o.amount_paid || o.total || 0)}`;
  } else if (ev.type === "invoice.payment_failed" && cus && cus.card !== "fail" && !db.setting(`retry_${o.id}`, null) && (await retryInvoice(cus, o))) {
    result = `${cus.name}: first charge did not go through, charged again and paid`;
  } else if (ev.type === "invoice.payment_failed" && cus) {
    db.run("update customers set status = 'past_due' where id = ?", cus.id);
    const c = company(cus.company_id);
    if (c.rules.graceCredit && cus.grace_for !== o.id) {
      db.run("update customers set grace_for = ? where id = ?", o.id, cus.id);
      await addCredit(cus.id, 500, "Grace credit while the card is updated", "UnitIQ", { reasonMeta: { k: "rg" } });
      mail(cus, "Your payment didn't go through", "Your work keeps running. Please update your card from your billing page. We added a $5.00 credit for the trouble.", { k: "failed" });
      result = `Card failed for ${cus.name}: work keeps running, grace credit added`;
    } else result = `Card failed for ${cus.name}`;
    notice(cus.company_id, cus.id, "payment_failed", `Card failed: ${cus.name}`, `Invoice ${o.number || ""} for ${P.money(o.amount_due || o.total || 0)} was not paid. Their work keeps running while Stripe retries.`, `#/c/${cus.company_id}/cust/${cus.id}`);
  } else if (ev.type === "invoice.finalized" && cus) {
    result = `Invoice ${o.number || ""} for ${cus.name}: ${P.money(o.total || 0)}`;
  } else if (ev.type === "checkout.session.completed") {
    const su = db.get("select * from signups where session_id = ?", o.id);
    if (su) { await finishSignup(o.id); result = `New sign-up finished: ${su.name}`; cid = su.company_id; }
    const pk = db.get("select * from packs where session_id = ?", o.id);
    if (pk) { await finishPack(o.id); result = `Credit pack paid: ${P.money(pk.paid_cents)}`; cid = pk.company_id; }
  } else if (ev.type === "subscription_schedule.released" && cus && cus.pending && cus.pending.schedule === o.id) {
    await completeMove(cus); result = `${cus.name} moved plan`;
  }
  db.run("insert or ignore into stripe_events(id, company_id, type, via, result) values(?,?,?,?,?)", ev.id, cid, ev.type, via, result);
  return result;
}
async function handleWebhook(raw, sigHeader, queue) {
  const secret = MODE() === "mock" ? db.setting("mock_webhook_secret") : process.env.STRIPE_WEBHOOK_SECRET;
  if (!verifySignature(raw, sigHeader, secret)) {
    db.run("insert into stripe_events(id, type, via, result) values(?,?,?,?)", "rejected_" + Date.now() + Math.random(), "unknown", "webhook", secret ? "Signature did not match. Ignored" : "No webhook secret set. Ignored");
    return false;
  }
  const ev = JSON.parse(raw);
  await queue(() => handleEvent(ev, "webhook"));
  return true;
}
async function pollEvents() {
  if (MODE() === "mock") return;
  // newest first, page back until an event already handled (at most 10 pages)
  const fresh = [];
  let after = null;
  for (let page = 0; page < 10; page++) {
    const list = await stripe(null).get("/v1/events", { limit: 100, types: WEBHOOK_TYPES, ...(after ? { starting_after: after } : {}) }, "Read new Stripe events");
    const data = list.data || [];
    let seen = false;
    for (const ev of data) { if (db.get("select 1 from stripe_events where id = ?", ev.id)) { seen = true; break; } fresh.push(ev); }
    if (seen || !list.has_more || !data.length) break;
    after = data[data.length - 1].id;
  }
  for (const ev of fresh.reverse()) {
    if (db.get("select 1 from stripe_events where id = ?", ev.id)) continue;
    const o = (ev.data && ev.data.object) || {};
    const known = customerByStripe(o.customer) || (ev.type === "checkout.session.completed" && (db.get("select 1 from signups where session_id = ?", o.id) || db.get("select 1 from packs where session_id = ?", o.id)));
    if (known) await handleEvent(ev, "events list");
  }
}
function wireMock(queue) {
  if (MODE() !== "mock") return;
  const mock = require("./stripe/mock");
  mock.setDeliver((e) => {
    if (!WEBHOOK_TYPES.includes(e.type)) return;
    const raw = JSON.stringify(e);
    handleWebhook(raw, sign(raw, db.setting("mock_webhook_secret")), (fn) => fn()).catch((err) => console.error("event", e.type, err.message));
  });
}

function addMonthUTC(t) { const d = new Date(t * 1000); const day = d.getUTCDate(); d.setUTCMonth(d.getUTCMonth() + 1); if (d.getUTCDate() < day) d.setUTCDate(0); return Math.floor(d / 1000); }

module.exports = {
  renamePortal,
  simNow,
  company, companyBySlug, customer, items, rates, plans, plan, publicCompany, snapshot, overview, insights, customerDetail, adminOverview,
  setupPlatform, setupCompanyStripe, createStripeCustomer, addCustomer, signup, finishSignup, portal,
  ingest, runDays, warnNow, fixPayments, packsFor, buyPack, finishPack, seedUsage, profitNow, askQuestion, notice, trustRules, answerQuestion, creditOpenQuestions, addCredit, undo, scheduleMove, upgradeNow, sendSuggestion, setPrefs, autoRules, bestPlanCheck,
  priceUnitReport, setItemPrice, moveToCurrentPrices, olderPriceCustomers, planTest, providerCheck, setRate,
  reconcile, feesFor, billFee, feeSettings, handleEvent, handleWebhook, pollEvents, wireMock, logAction, WEBHOOK_TYPES,
};
