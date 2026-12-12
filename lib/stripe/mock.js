// A pretend Stripe, used when STRIPE_MODE=mock. It answers the same API calls UnitIQ makes
// to real Stripe (meters, prices, subscriptions, test clocks, credit grants, alerts, invoices,
// Checkout, the customer portal and events) and keeps its own records in data/mock-stripe.json,
// separate from UnitIQ's database. Tomorrow you switch to your real Stripe sandbox and none of
// UnitIQ's code changes.
const fs = require("fs");
const path = require("path");

const FILE = process.env.MG_MOCK_FILE || path.join(__dirname, "..", "..", "data", "mock-stripe.json");
let S = null;
let deliver = null; // set by the app: receives each new event, like a webhook

function blank() {
  return { n: 0, meters: {}, products: {}, prices: {}, coupons: {}, portalConfigs: {}, portalSessions: {}, clocks: {}, customers: {}, pms: {},
    subs: {}, meterEvents: [], identifiers: {}, alerts: {}, grants: {}, invoices: {}, invoiceItems: {}, schedules: {}, sessions: {}, events: [], invNo: 1000 };
}
function load() { if (!S) { try { S = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { S = blank(); } } return S; }
function save() { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE + ".tmp", JSON.stringify(S)); fs.renameSync(FILE + ".tmp", FILE); }
function reset() { S = blank(); save(); }
const setDeliver = (fn) => { deliver = fn; };

const id = (p) => `${p}_mock${(++load().n).toString(36).padStart(6, "0")}`;
const realNow = () => Math.floor(Date.now() / 1000);
const nowFor = (cusId) => { const c = S.customers[cusId]; return c && c.test_clock && S.clocks[c.test_clock] ? S.clocks[c.test_clock].frozen_time : realNow(); };
const addMonth = (t) => { const d = new Date(t * 1000); const day = d.getUTCDate(); d.setUTCMonth(d.getUTCMonth() + 1); if (d.getUTCDate() < day) d.setUTCDate(0); return Math.floor(d / 1000); };
const arr = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.keys(x).sort((a, b) => a - b).map((k) => x[k]) : []);
const num = (x, d = 0) => (x === undefined || x === "" ? d : Number(x));
const clone = (o) => JSON.parse(JSON.stringify(o));
class Err extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const need = (cond, msg, status = 400) => { if (!cond) throw new Err(status, msg); };

// Form body parser: a[b][0][c]=1 becomes {a:{b:{0:{c:"1"}}}}
function parse(body) {
  const out = {};
  for (const pair of String(body || "").split("&").filter(Boolean)) {
    const eq = pair.indexOf("=");
    const k = decodeURIComponent(pair.slice(0, eq).replace(/\+/g, " ")), v = decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, " "));
    const keys = k.replace(/\]/g, "").split("[");
    let o = out;
    keys.forEach((key, i) => { if (i === keys.length - 1) o[key] = v; else { if (typeof o[key] !== "object") o[key] = {}; o = o[key]; } });
  }
  return out;
}

function event(type, object, cusId) {
  const e = { id: id("evt"), object: "event", type, created: cusId ? nowFor(cusId) : realNow(), data: { object: clone(object) }, livemode: false };
  S.events.unshift(e);
  if (S.events.length > 2000) S.events.length = 2000;
  if (deliver) setImmediate(() => deliver(e));
  return e;
}

// ---------- pricing arithmetic, the way Stripe rates a price ----------
function amountFor(price, qty) {
  qty = Math.round(Number(qty || 0) * 1e4) / 1e4; // Stripe adds meter values in decimal, not floating point
  if (price.transform_quantity && price.transform_quantity.divide_by) qty = Math[price.transform_quantity.round === "down" ? "floor" : "ceil"](qty / num(price.transform_quantity.divide_by, 1));
  if (price.billing_scheme === "tiered") {
    let left = qty, prev = 0, amt = 0;
    for (const t of price.tiers) {
      const cap = t.up_to === "inf" || t.up_to === null ? Infinity : Number(t.up_to);
      const take = Math.max(0, Math.min(left, cap - prev));
      if (take > 0 || (left > 0 && prev < cap)) amt += num(t.flat_amount_decimal ?? t.flat_amount, 0) * (take > 0 ? 1 : 0);
      amt += take * num(t.unit_amount_decimal ?? t.unit_amount, 0);
      left -= take; prev = cap;
      if (left <= 0) break;
    }
    return amt;
  }
  return qty * num(price.unit_amount_decimal ?? price.unit_amount, 0);
}
function usage(cusId, eventName, from, to) {
  let s = 0;
  for (const e of S.meterEvents) if (e.customer === cusId && e.event_name === eventName && e.ts >= from && e.ts < to) s += e.value;
  return s;
}
const meterOf = (price) => price.recurring && price.recurring.meter && S.meters[price.recurring.meter];

const q4 = (q) => +Number(q || 0).toFixed(4);
function lineFor(price, amount, qty, period, desc, subItem) {
  qty = q4(qty); desc = String(desc).replace(/^(-?\d+\.\d{5,})/, (m) => String(q4(m)));
  return { id: id("il"), object: "line_item", amount: Math.round(amount), currency: price ? price.currency : "usd", description: desc, quantity: qty, period,
    pricing: price ? { type: "price_details", price_details: { price: price.id, product: price.product } } : null, parent: subItem ? { subscription_item_details: { subscription_item: subItem } } : null };
}

// Lines for a subscription's invoice that closes the period ending at `end`.
function cycleLines(sub, end, nextEnd) {
  const lines = [];
  for (const it of sub.items) {
    const pr = S.prices[it.price];
    if (pr.recurring.usage_type === "metered") {
      const m = meterOf(pr), from = it.usage_from || sub.start;
      const q = m ? usage(sub.customer, m.event_name, from, end) : 0;
      lines.push(lineFor(pr, amountFor(pr, q), q, { start: from, end }, `${q} × ${pr.nickname || "usage"}`, it.id));
    } else {
      lines.push(lineFor(pr, amountFor(pr, it.quantity || 1), it.quantity || 1, { start: end, end: nextEnd }, `${it.quantity || 1} × ${pr.nickname || "plan"}`, it.id));
    }
  }
  return lines;
}

function grantBalance(g) { return g.voided_at ? 0 : Math.max(0, num(g.amount.monetary.value) - (g.used || 0)); }
function totals(inv, sub, consume) {
  const subtotal = inv.lines.data.reduce((a, l) => a + l.amount, 0);
  let discount = 0;
  const d = sub && (sub.discounts || []).find((x) => x.months_left > 0);
  if (d) { const c = S.coupons[d.coupon]; if (c) discount = Math.round(c.percent_off ? (subtotal * num(c.percent_off)) / 100 : Math.min(subtotal, num(c.amount_off))); }
  const meteredAmt = Math.max(0, inv.lines.data.filter((l) => l.pricing && S.prices[l.pricing.price_details.price] && S.prices[l.pricing.price_details.price].recurring && S.prices[l.pricing.price_details.price].recurring.usage_type === "metered").reduce((a, l) => a + l.amount, 0));
  let credit = 0; const used = [];
  for (const g of Object.values(S.grants).filter((g) => g.customer === inv.customer && grantBalance(g) > 0)) {
    const take = Math.min(grantBalance(g), meteredAmt - credit);
    if (take <= 0) break;
    credit += take; used.push({ g, take });
  }
  if (consume) for (const u of used) u.g.used = (u.g.used || 0) + u.take;
  inv.subtotal = subtotal;
  inv.total_discount_amounts = discount ? [{ amount: discount, discount: d.coupon }] : [];
  inv.total_pretax_credit_amounts = credit ? [{ amount: credit, type: "credit_balance_transaction" }] : [];
  inv.total = Math.max(0, subtotal - discount - credit);
  inv.amount_due = inv.total;
  return inv;
}

function newInvoice(cusId, sub, lines, extra = {}) {
  const t = nowFor(cusId);
  const inv = { id: id("in"), object: "invoice", number: `MOCK-${++S.invNo}`, customer: cusId, subscription: sub ? sub.id : null, status: "draft",
    collection_method: "charge_automatically", currency: "usd", created: t, period_start: t, period_end: t, lines: { object: "list", data: lines }, amount_paid: 0,
    hosted_invoice_url: null, billing_reason: extra.billing_reason || "manual", ...extra };
  inv.hosted_invoice_url = `/stripe-mock/invoice/${inv.id}`;
  S.invoices[inv.id] = inv;
  return inv;
}
function finalizeAndPay(inv, sub) {
  totals(inv, sub, true);
  if (sub && inv.billing_reason === "subscription_cycle") for (const d of sub.discounts || []) if (d.months_left > 0) d.months_left--;
  inv.status = "open";
  event("invoice.finalized", inv, inv.customer);
  const cus = S.customers[inv.customer];
  const pm = cus && cus.invoice_settings && S.pms[cus.invoice_settings.default_payment_method];
  if (inv.amount_due <= 0) { inv.status = "paid"; event("invoice.paid", inv, inv.customer); return inv; }
  if (!pm || pm.behavior === "fail") {
    inv.attempt_count = (inv.attempt_count || 0) + 1;
    if (sub) sub.status = "past_due";
    event("invoice.payment_failed", inv, inv.customer);
    return inv;
  }
  inv.status = "paid"; inv.amount_paid = inv.amount_due;
  if (sub && sub.status === "past_due") sub.status = "active";
  event("invoice.paid", inv, inv.customer);
  return inv;
}

function subView(s) {
  const o = clone(s);
  o.object = "subscription";
  o.items = { object: "list", data: s.items.map((it) => ({ id: it.id, object: "subscription_item", price: clone(S.prices[it.price]), quantity: it.quantity, current_period_start: s.start, current_period_end: s.end })) };
  o.discounts = (s.discounts || []).filter((d) => d.months_left > 0).map((d) => d.coupon);
  delete o.start; delete o.end;
  return o;
}

function rollSubscription(s, to) {
  while (s.end <= to) {
    const next = addMonth(s.end);
    // a schedule that changes the plan at this renewal
    const sch = s.schedule && S.schedules[s.schedule];
    const inv = newInvoice(s.customer, s, cycleLines(s, s.end, next), { billing_reason: "subscription_cycle", created: s.end, period_start: s.start, period_end: s.end });
    for (const it of s.items) it.usage_from = s.end;
    if (sch && sch.status === "active" && sch.phases[1] && Number(sch.phases[0].end_date) <= s.end) {
      const ph = sch.phases[1];
      // the renewal invoice charges the new plan's fixed price for the coming period
      inv.lines.data = inv.lines.data.filter((l) => !(l.pricing && S.prices[l.pricing.price_details.price].recurring.usage_type === "licensed"));
      s.items = arr(ph.items).map((i) => ({ id: id("si"), price: i.price, quantity: num(i.quantity, 1), usage_from: s.end }));
      for (const it of s.items) { const pr = S.prices[it.price]; if (pr.recurring.usage_type === "licensed") inv.lines.data.push(lineFor(pr, amountFor(pr, it.quantity), it.quantity, { start: s.end, end: next }, `${it.quantity} × ${pr.nickname || "plan"}`, it.id)); }
      s.discounts = arr(ph.discounts).filter((d) => d.coupon).map((d) => ({ coupon: d.coupon, months_left: num(S.coupons[d.coupon] && S.coupons[d.coupon].duration_in_months, 1) }));
      if (ph.metadata) s.metadata = { ...s.metadata, ...ph.metadata };
      sch.status = "released"; sch.released_at = s.end; s.schedule = null;
      event("subscription_schedule.released", sch, s.customer);
      event("customer.subscription.updated", subView(s), s.customer);
    }
    s.start = s.end; s.end = next;
    finalizeAndPay(inv, s);
  }
}

function alertCheck(cusId, eventName) {
  const sub = Object.values(S.subs).find((s) => s.customer === cusId && s.status !== "canceled");
  for (const a of Object.values(S.alerts)) {
    if (a.status !== "active" || a.fired) continue;
    const f = arr(a.usage_threshold.filters)[0];
    const m = S.meters[a.usage_threshold.meter];
    if (!f || f.customer !== cusId || !m || m.event_name !== eventName) continue;
    const from = sub ? Math.min(...sub.items.map((i) => i.usage_from || sub.start)) : 0;
    const used = usage(cusId, eventName, Math.max(from, a.created_at_time || 0), Infinity);
    if (used >= num(a.usage_threshold.gte)) {
      a.fired = true;
      event("billing.alert.triggered", { object: "billing.alert_triggered", alert: clone(a), customer: cusId, value: used, created: nowFor(cusId) }, cusId);
    }
  }
}

// ---------- the API ----------
const R = [];
const on = (method, re, fn) => R.push([method, re, fn]);

on("GET", /^\/v1\/billing\/meters$/, () => ({ object: "list", data: Object.values(S.meters) }));
on("POST", /^\/v1\/billing\/meters$/, (b) => {
  need(b.event_name && b.display_name, "display_name and event_name are required");
  need(!Object.values(S.meters).some((m) => m.event_name === b.event_name && m.status === "active"), `A meter with event_name ${b.event_name} already exists`);
  const m = { id: id("mtr"), object: "billing.meter", status: "active", ...b }; S.meters[m.id] = m; return m;
});
on("POST", /^\/v1\/products$/, (b) => { const p = { id: id("prod"), object: "product", active: true, ...b }; S.products[p.id] = p; return p; });
on("POST", /^\/v1\/prices$/, (b) => {
  need(b.currency && b.product && b.recurring, "currency, product and recurring are required");
  if (b.recurring.usage_type === "metered") need(b.recurring.meter && S.meters[b.recurring.meter], "Metered prices need a meter");
  if (b.lookup_key && b.transfer_lookup_key) for (const p of Object.values(S.prices)) if (p.lookup_key === b.lookup_key) p.lookup_key = null;
  const p = { id: id("price"), object: "price", active: true, ...b, tiers: b.tiers ? arr(b.tiers) : undefined };
  if (b.billing_scheme === "tiered") need(p.tiers && p.tiers.length, "Tiered prices need tiers");
  S.prices[p.id] = p; return p;
});
on("POST", /^\/v1\/coupons$/, (b) => { const c = { id: id("co"), object: "coupon", ...b }; S.coupons[c.id] = c; return c; });
on("POST", /^\/v1\/billing_portal\/configurations$/, (b) => { const c = { id: id("bpc"), object: "billing_portal.configuration", ...b }; S.portalConfigs[c.id] = c; return c; });
on("POST", /^\/v1\/billing_portal\/configurations\/([^/]+)$/, (b, m) => { const c = S.portalConfigs[m[1]]; need(c, "No such configuration", 404); Object.assign(c, b); return c; });
on("POST", /^\/v1\/billing_portal\/sessions$/, (b) => {
  need(S.customers[b.customer], "No such customer");
  const origin = new URL(b.return_url || "http://localhost:4242").origin;
  const s = { id: id("bps"), object: "billing_portal.session", customer: b.customer, return_url: b.return_url };
  s.url = `${origin}/stripe-mock/portal/${s.id}`; S.portalSessions[s.id] = s; return s;
});
on("POST", /^\/v1\/test_helpers\/test_clocks$/, (b) => { const c = { id: id("clock"), object: "test_helpers.test_clock", frozen_time: num(b.frozen_time, realNow()), status: "ready", name: b.name }; S.clocks[c.id] = c; return c; });
on("GET", /^\/v1\/test_helpers\/test_clocks\/([^/]+)$/, (b, m) => { need(S.clocks[m[1]], "No such test clock", 404); return S.clocks[m[1]]; });
on("POST", /^\/v1\/test_helpers\/test_clocks\/([^/]+)\/advance$/, (b, m) => {
  const c = S.clocks[m[1]]; need(c, "No such test clock", 404);
  const to = num(b.frozen_time); need(to > c.frozen_time, "The new time must be after the current frozen time");
  for (const s of Object.values(S.subs)) if (S.customers[s.customer] && S.customers[s.customer].test_clock === c.id && s.status !== "canceled") rollSubscription(s, to);
  c.frozen_time = to; c.status = "ready";
  return c;
});
on("POST", /^\/v1\/customers$/, (b) => {
  if (b.test_clock) { need(S.clocks[b.test_clock], "No such test clock"); need(Object.values(S.customers).filter((x) => x.test_clock === b.test_clock).length < 3, "A test clock can have at most 3 customers"); }
  const c = { id: id("cus"), object: "customer", created: b.test_clock ? S.clocks[b.test_clock].frozen_time : realNow(), invoice_settings: {}, metadata: {}, ...b }; S.customers[c.id] = c; return c;
});
on("GET", /^\/v1\/customers\/([^/]+)$/, (b, m) => { need(S.customers[m[1]], "No such customer", 404); return S.customers[m[1]]; });
on("POST", /^\/v1\/customers\/([^/]+)$/, (b, m) => {
  const c = S.customers[m[1]]; need(c, "No such customer", 404);
  for (const [k, v] of Object.entries(b)) c[k] = typeof v === "object" && c[k] && typeof c[k] === "object" ? { ...c[k], ...v } : v;
  return c;
});
on("POST", /^\/v1\/payment_methods\/([^/]+)\/attach$/, (b, m) => {
  need(S.customers[b.customer], "No such customer");
  const kinds = { pm_card_visa: ["4242", "ok"], pm_card_mastercard: ["4444", "ok"], pm_card_chargeCustomerFail: ["0341", "fail"] };
  const k = kinds[m[1]]; need(k, `No such PaymentMethod: '${m[1]}'`);
  const pm = { id: id("pm"), object: "payment_method", customer: b.customer, card: { brand: k[0] === "4444" ? "mastercard" : "visa", last4: k[0] }, behavior: k[1] };
  S.pms[pm.id] = pm; return pm;
});
on("POST", /^\/v1\/subscriptions$/, (b) => {
  const cus = S.customers[b.customer]; need(cus, "No such customer");
  const items = arr(b.items); need(items.length && items.every((i) => S.prices[i.price]), "Every item needs a valid price");
  const t = nowFor(b.customer);
  const s = { id: id("sub"), customer: b.customer, status: "active", created: t, start: t, end: addMonth(t), metadata: b.metadata || {}, schedule: null,
    items: items.map((i) => ({ id: id("si"), price: i.price, quantity: S.prices[i.price].recurring.usage_type === "metered" ? undefined : num(i.quantity, 1), usage_from: t })),
    discounts: arr(b.discounts).filter((d) => d.coupon).map((d) => ({ coupon: d.coupon, months_left: num(S.coupons[d.coupon] && S.coupons[d.coupon].duration_in_months, 1) })) };
  S.subs[s.id] = s;
  const lic = s.items.filter((i) => S.prices[i.price].recurring.usage_type === "licensed");
  if (lic.length) finalizeAndPay(newInvoice(s.customer, s, lic.map((it) => { const pr = S.prices[it.price]; return lineFor(pr, amountFor(pr, it.quantity), it.quantity, { start: s.start, end: s.end }, `${it.quantity} × ${pr.nickname || "plan"}`, it.id); }), { billing_reason: "subscription_create" }), s);
  event("customer.subscription.created", subView(s), s.customer);
  return subView(s);
});
on("GET", /^\/v1\/subscriptions\/([^/]+)$/, (b, m) => { need(S.subs[m[1]], "No such subscription", 404); return subView(S.subs[m[1]]); });
on("POST", /^\/v1\/subscriptions\/([^/]+)$/, (b, m) => {
  const s = S.subs[m[1]]; need(s, "No such subscription", 404);
  need(!s.schedule || !b.items, "This subscription is managed by a subscription schedule");
  const t = nowFor(s.customer), frac = Math.max(0, Math.min(1, (s.end - t) / Math.max(1, s.end - s.start)));
  const proLines = [];
  for (const i of arr(b.items)) {
    if (!i.id) { need(S.prices[i.price], "No such price"); s.items.push({ id: id("si"), price: i.price, quantity: S.prices[i.price].recurring.usage_type === "metered" ? undefined : num(i.quantity, 1), usage_from: t }); continue; }
    const it = s.items.find((x) => x.id === i.id); need(it, `No such subscription item ${i.id}`);
    if (i.deleted === "true") {
      const oldP = S.prices[it.price];
      if (oldP.recurring.usage_type === "metered" && b.proration_behavior === "always_invoice") { const mtr = meterOf(oldP), q = mtr ? usage(s.customer, mtr.event_name, it.usage_from || s.start, t) : 0; proLines.push(lineFor(oldP, amountFor(oldP, q), q, { start: it.usage_from || s.start, end: t }, `${q} × ${oldP.nickname} (before the change)`, it.id)); }
      else if (oldP.recurring.usage_type === "licensed" && b.proration_behavior === "always_invoice") proLines.push(lineFor(oldP, -amountFor(oldP, it.quantity || 1) * frac, it.quantity || 1, { start: t, end: s.end }, `Unused time on ${oldP.nickname}`, it.id));
      s.items = s.items.filter((x) => x !== it); continue;
    }
    need(S.prices[i.price], "No such price");
    const oldP = S.prices[it.price], newP = S.prices[i.price];
    if (oldP.id === newP.id) continue;
    if (oldP.recurring.usage_type === "licensed") {
      if (b.proration_behavior === "always_invoice" || b.proration_behavior === "create_prorations") {
        proLines.push(lineFor(oldP, -amountFor(oldP, it.quantity || 1) * frac, it.quantity || 1, { start: t, end: s.end }, `Unused time on ${oldP.nickname}`, it.id));
        proLines.push(lineFor(newP, amountFor(newP, it.quantity || 1) * frac, it.quantity || 1, { start: t, end: s.end }, `Remaining time on ${newP.nickname}`, it.id));
      }
    } else if (b.proration_behavior === "always_invoice") {
      const mtr = meterOf(oldP), q = mtr ? usage(s.customer, mtr.event_name, it.usage_from || s.start, t) : 0;
      proLines.push(lineFor(oldP, amountFor(oldP, q), q, { start: it.usage_from || s.start, end: t }, `${q} × ${oldP.nickname} (before the change)`, it.id));
      it.usage_from = t;
    }
    it.price = newP.id;
  }
  if (b.discounts) s.discounts = arr(b.discounts).filter((d) => d.coupon).map((d) => ({ coupon: d.coupon, months_left: num(S.coupons[d.coupon] && S.coupons[d.coupon].duration_in_months, 1) }));
  if (b.metadata) s.metadata = { ...s.metadata, ...b.metadata };
  if (b.cancel_at_period_end !== undefined) s.cancel_at_period_end = b.cancel_at_period_end === "true";
  if (proLines.length && b.proration_behavior === "always_invoice") finalizeAndPay(newInvoice(s.customer, s, proLines, { billing_reason: "subscription_update" }), null);
  event("customer.subscription.updated", subView(s), s.customer);
  return subView(s);
});
on("POST", /^\/v1\/billing\/alerts$/, (b) => {
  need(b.alert_type === "usage_threshold" && b.usage_threshold && S.meters[b.usage_threshold.meter], "usage_threshold with a valid meter is required");
  const f = arr(b.usage_threshold.filters)[0]; need(f && S.customers[f.customer], "A customer filter is required");
  const a = { id: id("alrt"), object: "billing.alert", status: "active", title: b.title, alert_type: b.alert_type, usage_threshold: { ...b.usage_threshold, filters: arr(b.usage_threshold.filters) }, created_at_time: nowFor(f.customer) };
  S.alerts[a.id] = a; return a;
});
on("POST", /^\/v1\/billing\/meter_events$/, (b) => {
  const m = Object.values(S.meters).find((x) => x.event_name === b.event_name && x.status === "active"); need(m, `No active meter for event_name ${b.event_name}`);
  const cus = b.payload && b.payload.stripe_customer_id; need(S.customers[cus], "No such customer in payload");
  const ts = num(b.timestamp, nowFor(cus)), now = nowFor(cus);
  need(ts <= now + 300, "Timestamp can't be more than 5 minutes in the future");
  need(ts >= now - 35 * 86400, "Timestamp must be within the past 35 days");
  if (b.identifier) { need(!S.identifiers[b.identifier], `An event already exists with identifier ${b.identifier}`); S.identifiers[b.identifier] = 1; }
  const value = num(b.payload.value, 1); need(Number.isFinite(value), "value must be a number");
  S.meterEvents.push({ customer: cus, event_name: b.event_name, ts, value });
  alertCheck(cus, b.event_name);
  return { object: "billing.meter_event", event_name: b.event_name, identifier: b.identifier, timestamp: ts, payload: b.payload };
});
on("POST", /^\/v1\/billing\/credit_grants$/, (b) => {
  need(S.customers[b.customer], "No such customer");
  need(b.amount && b.amount.monetary && num(b.amount.monetary.value) > 0, "amount[monetary][value] must be positive");
  const g = { id: id("credgr"), object: "billing.credit_grant", ...b, created: nowFor(b.customer), used: 0, voided_at: null }; S.grants[g.id] = g; return g;
});
on("POST", /^\/v1\/billing\/credit_grants\/([^/]+)\/void$/, (b, m) => { const g = S.grants[m[1]]; need(g, "No such credit grant", 404); need(!g.voided_at, "Already voided"); g.voided_at = nowFor(g.customer); return g; });
on("POST", /^\/v1\/invoices\/create_preview$/, (b) => {
  const s = S.subs[b.subscription]; need(s && s.customer === b.customer, "No such subscription for this customer");
  const t = nowFor(s.customer);
  const lines = cycleLines(s, t + 1, addMonth(s.end)).map((l) => (l.period.start >= t + 1 ? { ...l, period: { start: s.end, end: addMonth(s.end) } } : l));
  const inv = { object: "invoice", id: "upcoming", customer: s.customer, subscription: s.id, status: "draft", currency: "usd", lines: { object: "list", data: lines }, period_start: s.start, period_end: s.end, next_payment_attempt: s.end };
  return totals(inv, s, false);
});
on("GET", /^\/v1\/invoices$/, (b) => {
  let list = Object.values(S.invoices).filter((i) => (!b.customer || i.customer === b.customer) && (!b.subscription || i.subscription === b.subscription));
  list.sort((a, c) => c.created - a.created || (c.id > a.id ? 1 : -1));
  return { object: "list", data: list.slice(0, num(b.limit, 10)), has_more: list.length > num(b.limit, 10) };
});
on("GET", /^\/v1\/invoices\/([^/]+)$/, (b, m) => { need(S.invoices[m[1]], "No such invoice", 404); return S.invoices[m[1]]; });
on("POST", /^\/v1\/invoiceitems$/, (b) => { need(S.customers[b.customer], "No such customer"); const ii = { id: id("ii"), object: "invoiceitem", ...b, amount: num(b.amount), invoice: null }; S.invoiceItems[ii.id] = ii; return ii; });
on("POST", /^\/v1\/invoices$/, (b) => {
  need(S.customers[b.customer], "No such customer");
  const pending = Object.values(S.invoiceItems).filter((i) => i.customer === b.customer && !i.invoice);
  const inv = newInvoice(b.customer, null, pending.map((i) => ({ ...lineFor(null, i.amount, 1, { start: nowFor(b.customer), end: nowFor(b.customer) }, i.description), currency: i.currency || "usd" })), { billing_reason: "manual", description: b.description, metadata: b.metadata || {} });
  for (const i of pending) i.invoice = inv.id;
  totals(inv, null, false);
  return inv;
});
on("POST", /^\/v1\/invoices\/([^/]+)\/finalize$/, (b, m) => { const inv = S.invoices[m[1]]; need(inv && inv.status === "draft", "Only a draft invoice can be finalized"); totals(inv, null, false); inv.status = "open"; event("invoice.finalized", inv, inv.customer); return inv; });
on("POST", /^\/v1\/invoices\/([^/]+)\/pay$/, (b, m) => {
  const inv = S.invoices[m[1]]; need(inv && inv.status === "open", "Only an open invoice can be paid");
  const cus = S.customers[inv.customer], pm = cus.invoice_settings && S.pms[cus.invoice_settings.default_payment_method];
  need(pm, "This customer has no default payment method", 402);
  if (pm.behavior === "fail") { event("invoice.payment_failed", inv, inv.customer); throw new Err(402, "Your card was declined."); }
  inv.status = "paid"; inv.amount_paid = inv.amount_due; event("invoice.paid", inv, inv.customer); return inv;
});
on("POST", /^\/v1\/subscription_schedules$/, (b) => {
  const s = S.subs[b.from_subscription]; need(s, "No such subscription"); need(!s.schedule, "This subscription already has a schedule");
  const sch = { id: id("sub_sched"), object: "subscription_schedule", subscription: s.id, customer: s.customer, status: "active", end_behavior: "release",
    phases: [{ start_date: s.start, end_date: s.end, items: s.items.map((i) => ({ price: i.price, quantity: i.quantity })) }] };
  S.schedules[sch.id] = sch; s.schedule = sch.id; return sch;
});
on("POST", /^\/v1\/subscription_schedules\/([^/]+)$/, (b, m) => {
  const sch = S.schedules[m[1]]; need(sch && sch.status === "active", "No such active schedule");
  const phases = arr(b.phases).map((p) => ({ ...p, items: arr(p.items), discounts: p.discounts ? arr(p.discounts) : undefined }));
  need(phases.length >= 1 && phases.every((p) => p.items.length && p.items.every((i) => S.prices[i.price])), "Each phase needs items with valid prices");
  need(Number(phases[0].start_date) === sch.phases[0].start_date, "The first phase must keep its start date");
  sch.phases = phases.map((p, i) => ({ ...p, start_date: i === 0 ? Number(p.start_date) : Number(phases[i - 1].end_date || sch.phases[0].end_date), end_date: p.end_date ? Number(p.end_date) : null }));
  if (b.end_behavior) sch.end_behavior = b.end_behavior;
  return sch;
});
on("POST", /^\/v1\/subscription_schedules\/([^/]+)\/release$/, (b, m) => {
  const sch = S.schedules[m[1]]; need(sch && sch.status === "active", "No such active schedule");
  sch.status = "released"; const s = S.subs[sch.subscription]; if (s) s.schedule = null; return sch;
});
on("GET", /^\/v1\/events$/, (b) => {
  const types = b.types ? arr(b.types) : null;
  let list = S.events.filter((e) => !types || types.includes(e.type));
  if (b.starting_after) { const i = list.findIndex((e) => e.id === b.starting_after); list = i >= 0 ? list.slice(i + 1) : []; }
  const lim = num(b.limit, 10);
  return { object: "list", data: list.slice(0, lim), has_more: list.length > lim };
});
on("POST", /^\/v1\/checkout\/sessions$/, (b) => {
  if (b.mode === "payment") {
    // a one-off payment, such as a credit pack, priced inline
    const li = arr(b.line_items); need(li.length && li.every((l) => l.price_data && num(l.price_data.unit_amount) > 0), "line_items need price_data with a unit_amount");
    need(S.customers[b.customer], "No such customer");
    const origin = new URL(b.success_url).origin;
    const s = { id: id("cs_test"), object: "checkout.session", status: "open", mode: "payment", payment_status: "unpaid", customer: b.customer, line_items: li, metadata: b.metadata || {},
      amount_total: li.reduce((a, l) => a + num(l.price_data.unit_amount) * (num(l.quantity, 1)), 0), currency: "usd", success_url: b.success_url, cancel_url: b.cancel_url, payment_intent: null };
    s.url = `${origin}/stripe-mock/checkout/${s.id}`; S.sessions[s.id] = s; return s;
  }
  need(b.mode === "subscription", "Only subscription and payment modes are supported here");
  const li = arr(b.line_items); need(li.length && li.every((l) => S.prices[l.price]), "line_items need valid prices");
  if (b.customer) need(S.customers[b.customer], "No such customer");
  const origin = new URL(b.success_url).origin;
  const s = { id: id("cs_test"), object: "checkout.session", status: "open", mode: "subscription", customer: b.customer || null, customer_email: b.customer_email || null,
    line_items: li, metadata: b.metadata || {}, subscription_data: b.subscription_data || {}, success_url: b.success_url, cancel_url: b.cancel_url, subscription: null };
  s.url = `${origin}/stripe-mock/checkout/${s.id}`; S.sessions[s.id] = s; return s;
});
on("GET", /^\/v1\/checkout\/sessions\/([^/]+)$/, (b, m) => { need(S.sessions[m[1]], "No such checkout session", 404); return S.sessions[m[1]]; });

function handle(method, urlPath, body) {
  load();
  const [p, qs] = urlPath.split("?");
  const params = method === "GET" ? parse(qs || body) : parse(body);
  for (const [m, re, fn] of R) {
    const mm = method === m && p.match(re);
    if (!mm) continue;
    try {
      const out = fn(params, mm);
      if (method !== "GET") save();
      return { status: 200, body: clone(out) };
    } catch (e) {
      if (method !== "GET") save();
      return { status: e.status || 500, body: { error: { message: e.message, type: "invalid_request_error" } } };
    }
  }
  return { status: 404, body: { error: { message: `Unrecognized request URL (${method}: ${p})` } } };
}

// ---------- pretend Stripe pages: Checkout, the customer portal and hosted invoices ----------
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const money = (c) => "$" + (Number(c || 0) / 100).toFixed(2);
function page(title, inner) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>*{box-sizing:border-box}body{margin:0;overflow-wrap:anywhere;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f9fc;color:#1a1f36}.bar{background:#fdf1dc;color:#7a4b00;font-size:13px;padding:6px 14px;text-align:center}
.w{max-width:460px;margin:28px auto;padding:0 16px}.c{background:#fff;border:1px solid #e3e8ee;border-radius:10px;padding:20px;margin-bottom:14px}h1{font-size:20px;margin:0 0 12px}
.ln{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-top:1px solid #eef1f5}.mu{color:#6a7383;font-size:13px}label{display:block;font-size:13px;font-weight:600;margin:10px 0 4px}
input{width:100%;box-sizing:border-box;font:inherit;padding:9px 10px;border:1px solid #d5dbe1;border-radius:6px}button,.b{display:inline-block;margin-top:14px;width:100%;background:#635bff;color:#fff;border:0;border-radius:6px;padding:11px;font:inherit;font-weight:600;cursor:pointer;text-align:center;text-decoration:none}.err{color:#b4234a}</style></head>
<body><div class="bar">Pretend Stripe (mock mode). No real money. With a Stripe test key, Stripe shows its own page here.</div><div class="w">${inner}</div></body></html>`;
}
function checkoutPage(sid, error) {
  load(); const s = S.sessions[sid];
  if (!s) return page("Not found", `<div class="c">This checkout link has expired.</div>`);
  if (s.status === "complete") return page("Paid", `<div class="c"><h1>Already paid</h1><a class="b" href="${esc(s.success_url.replace("{CHECKOUT_SESSION_ID}", s.id))}">Continue</a></div>`);
  if (s.mode === "payment") {
    const c = S.customers[s.customer] || {};
    return page("Checkout", `<div class="c"><h1>Pay ${money(s.amount_total)}</h1>${s.line_items.map((l) => `<div class="ln"><span>${esc(l.price_data.product_data && l.price_data.product_data.name)}</span><span>${money(l.price_data.unit_amount)}</span></div>`).join("")}</div>
<form class="c" method="post" action="/stripe-mock/checkout/${esc(s.id)}">${error ? `<p class="err">${esc(error)}</p>` : ""}<label>Email</label><input name="email" type="email" required value="${esc(c.email || "")}">
<label>Card number</label><input name="card" value="4242 4242 4242 4242" inputmode="numeric"><p class="mu">4242 4242 4242 4242 pays. 4000 0000 0000 0002 is declined.</p><button>Pay ${money(s.amount_total)}</button></form><p class="mu"><a href="${esc(s.cancel_url || "/")}">Cancel</a></p>`);
  }
  const lines = s.line_items.map((l) => { const p = S.prices[l.price]; const metered = p.recurring.usage_type === "metered"; return `<div class="ln"><span>${esc(p.nickname || "Item")}</span><span>${metered ? "By usage" : money(amountFor(p, l.quantity || 1)) + " / month"}</span></div>`; }).join("");
  const email = s.customer ? S.customers[s.customer].email : s.customer_email || "";
  return page("Checkout", `<div class="c"><h1>Subscribe</h1>${lines}</div><form class="c" method="post" action="/stripe-mock/checkout/${esc(s.id)}">
${error ? `<p class="err">${esc(error)}</p>` : ""}<label>Email</label><input name="email" type="email" required value="${esc(email)}"><label>Name</label><input name="name" required value="${esc(s.customer ? S.customers[s.customer].name || "" : "")}">
<label>Card number</label><input name="card" value="4242 4242 4242 4242" inputmode="numeric"><p class="mu">4242 4242 4242 4242 pays. 4000 0000 0000 0341 saves but later charges fail. 4000 0000 0000 0002 is declined.</p>
<button>Subscribe</button></form><p class="mu"><a href="${esc(s.cancel_url || "/")}">Cancel</a></p>`);
}
function completeCheckout(sid, form) {
  load(); const s = S.sessions[sid]; need(s && s.status === "open", "This checkout is closed");
  const card = String(form.card || "").replace(/\D/g, "");
  if (card.endsWith("0002")) throw new Err(402, "Your card was declined. Try 4242 4242 4242 4242.");
  if (s.mode === "payment") {
    const pi = { id: id("pi"), object: "payment_intent", amount: s.amount_total, currency: "usd", customer: s.customer, status: "succeeded", metadata: s.metadata, created: nowFor(s.customer) };
    S.paymentIntents = S.paymentIntents || {}; S.paymentIntents[pi.id] = pi;
    s.status = "complete"; s.payment_status = "paid"; s.payment_intent = pi.id;
    event("checkout.session.completed", s, s.customer);
    save();
    return s.success_url.replace("{CHECKOUT_SESSION_ID}", s.id);
  }
  let cusId = s.customer;
  if (!cusId) { const c = { id: id("cus"), object: "customer", email: form.email, name: form.name, created: realNow(), invoice_settings: {}, metadata: {} }; S.customers[c.id] = c; cusId = c.id; }
  else { S.customers[cusId].email = form.email || S.customers[cusId].email; S.customers[cusId].name = form.name || S.customers[cusId].name; }
  const pm = { id: id("pm"), object: "payment_method", customer: cusId, card: { brand: "visa", last4: card.slice(-4) || "4242" }, behavior: card.endsWith("0341") ? "fail" : "ok" };
  S.pms[pm.id] = pm; S.customers[cusId].invoice_settings = { default_payment_method: pm.id };
  const r = handle("POST", "/v1/subscriptions", require("./client").encode({ customer: cusId, items: s.line_items.map((l) => ({ price: l.price, quantity: S.prices[l.price].recurring.usage_type === "metered" ? undefined : l.quantity || 1 })), metadata: (s.subscription_data && s.subscription_data.metadata) || {} }).join("&"));
  need(r.status === 200, r.body.error && r.body.error.message);
  load(); const sess = S.sessions[sid];
  sess.status = "complete"; sess.customer = cusId; sess.subscription = r.body.id; sess.customer_details = { email: form.email, name: form.name };
  event("checkout.session.completed", sess, cusId);
  save();
  return sess.success_url.replace("{CHECKOUT_SESSION_ID}", sess.id);
}
function portalPage(pid) {
  load(); const p = S.portalSessions[pid];
  if (!p) return page("Not found", `<div class="c">This link has expired.</div>`);
  const c = S.customers[p.customer], pm = c.invoice_settings && S.pms[c.invoice_settings.default_payment_method];
  const invs = Object.values(S.invoices).filter((i) => i.customer === c.id && i.status !== "draft").sort((a, b) => b.created - a.created).slice(0, 12);
  return page("Billing", `<div class="c"><h1>${esc(c.name || c.email)}</h1><div class="ln"><span>Card</span><span>${pm ? `${esc(pm.card.brand)} ending ${esc(pm.card.last4)}` : "None"}</span></div>
<form method="post" action="/stripe-mock/portal/${esc(pid)}"><label>New card number</label><input name="card" value="4242 4242 4242 4242"><button>Update card</button></form></div>
<div class="c"><h1>Invoices</h1>${invs.map((i) => `<div class="ln"><a href="/stripe-mock/invoice/${esc(i.id)}">${new Date(i.created * 1000).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}</a><span>${money(i.total)} · ${esc(i.status)}</span></div>`).join("") || '<p class="mu">No invoices yet.</p>'}</div>
<a class="b" href="${esc(p.return_url)}">Back</a>`);
}
function portalUpdateCard(pid, form) {
  load(); const p = S.portalSessions[pid]; need(p, "Expired");
  const card = String(form.card || "").replace(/\D/g, "");
  const pm = { id: id("pm"), object: "payment_method", customer: p.customer, card: { brand: "visa", last4: card.slice(-4) || "4242" }, behavior: card.endsWith("0341") ? "fail" : "ok" };
  S.pms[pm.id] = pm; S.customers[p.customer].invoice_settings = { default_payment_method: pm.id };
  // retry open invoices, as Stripe does when the card changes
  for (const inv of Object.values(S.invoices).filter((i) => i.customer === p.customer && i.status === "open")) {
    if (pm.behavior === "ok") { inv.status = "paid"; inv.amount_paid = inv.amount_due; const s = S.subs[inv.subscription]; if (s) s.status = "active"; event("invoice.paid", inv, inv.customer); }
  }
  event("customer.updated", S.customers[p.customer], p.customer);
  save();
}
function invoicePage(iid) {
  load(); const i = S.invoices[iid];
  if (!i) return page("Not found", `<div class="c">No such invoice.</div>`);
  const c = S.customers[i.customer];
  return page("Invoice", `<div class="c"><h1>Invoice ${esc(i.number)}</h1><p class="mu">${esc(c ? c.name || c.email : "")} · ${esc(i.status)}</p>
${i.lines.data.map((l) => `<div class="ln"><span>${esc(l.description)}</span><span>${money(l.amount)}</span></div>`).join("")}
${(i.total_discount_amounts || []).map((d) => `<div class="ln"><span>Discount</span><span>-${money(d.amount)}</span></div>`).join("")}
${(i.total_pretax_credit_amounts || []).map((d) => `<div class="ln"><span>Credits applied</span><span>-${money(d.amount)}</span></div>`).join("")}
<div class="ln"><b>Total</b><b>${money(i.total)}</b></div></div>`);
}

module.exports = { handle, parse, reset, setDeliver, checkoutPage, completeCheckout, portalPage, portalUpdateCard, invoicePage, FILE, _state: () => load() };
