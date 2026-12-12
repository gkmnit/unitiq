// UnitIQ web app.  Start:  node server.js   then open  http://localhost:4242
require("./lib/env");
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const db = require("./lib/db");
const auth = require("./lib/auth");
const E = require("./lib/engine");
const { serial } = require("./lib/queue");
const N = require("./lib/notify");
const { MODE } = require("./lib/stripe/client");
const { createCompany, companyFromForm } = require("./lib/companies");

const PORT = Number(process.env.PORT || 4242);
const HOST = process.env.HOST || "0.0.0.0";
const PUB = path.join(__dirname, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const need = (cond, code, msg) => { if (!cond) throw new HttpError(code, msg); };

function send(res, code, data, headers = {}) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(data));
}
function html(res, code, body) { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); res.end(body); }
function readBody(req) {
  return new Promise((ok, bad) => { let b = ""; req.on("data", (d) => { b += d; if (b.length > 2e6) { bad(new Error("Too large")); req.destroy(); } }); req.on("end", () => ok(b)); req.on("error", bad); });
}
const formBody = (raw) => Object.fromEntries(new URLSearchParams(raw));
// behind a tunnel or a host (https), use the address the visitor used, so Stripe sends them back to it
const origin = (req) => `${String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim()}://${req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`}`;

// ---------- what each kind of login may see ----------
const isAdmin = (u) => u && u.role === "admin";
// the address a phone on the same Wi-Fi (or the laptop's hotspot) can open
// The laptop's addresses a phone can reach: Wi-Fi first, virtual adapters (WSL, Hyper-V, VirtualBox, VPN) left out
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|tailscale|zerotier|bluetooth/i.test(name)) continue;
    for (const i of list || []) if (i.family === "IPv4" && !i.internal && !/^169\.254\./.test(i.address)) out.push({ name, address: i.address, wifi: /wi-?fi|wlan|wireless/i.test(name) });
  }
  return out.sort((a, b) => b.wifi - a.wifi);
}
// on a host, PUBLIC_URL is the site's address, so the phone link points there and not at an inside address
const phoneUrls = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL) ? [`${(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL).replace(/\/$/, "")}/#/customer`] : (HOST === "0.0.0.0" ? lanAddresses().map((a) => `http://${a.address}:${PORT}/#/phone`) : []);
const phoneUrl = () => phoneUrls()[0] || null;
function companyGuard(u, cid) { need(u, 401, "Please log in"); need(auth.canCompany(u, cid), 403, "You can't see this company"); return Number(cid); }
function customerGuard(u, id) {
  need(u, 401, "Please log in");
  const c = E.customer(Number(id)); need(c, 404, "No such customer");
  need(auth.canCustomer(u, c), 403, "You can't see this customer");
  return c;
}
// Customers see their own bill, never the company's costs or internal notes.
function forCustomer(d) {
  const keep = ["questions", "id", "name", "email", "companyName", "company_id", "plan", "periodStart", "periodEnd", "now", "qty", "projQty", "bill", "billLines", "projBill", "pending", "warned", "economy", "pref", "cap_cents", "preview", "inbox", "invoices", "plans", "items", "status", "hasEconomy", "lang", "packs", "suggest", "balance", "companySlug"];
  return Object.fromEntries(keep.filter((k) => k in d).map((k) => [k, d[k]]));
}

// ---------- routes ----------
const R = [];
const on = (method, pattern, fn) => R.push([method, new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn]);

on("POST", "/api/login", async ({ body }) => { const r = auth.login(body.email, body.password); return { data: { user: r.user }, headers: { "Set-Cookie": auth.sessionCookie(r.sid) } }; });
on("POST", "/api/logout", async ({ user }) => { if (user) auth.logout(user.sid); return { data: { ok: true }, headers: { "Set-Cookie": auth.clearCookie() } }; });
on("GET", "/api/me", async ({ user }) => {
  const setup = db.setting("setup", null);
  const out = { user: user ? { ...user, sid: undefined } : null, mode: MODE(), setupDone: !!setup, phoneUrl: phoneUrls().join("  or  ") || null };
  if (user && isAdmin(user)) out.companies = db.all("select id, name, slug, industry, coalesce(industry || ' · ' || name, name) label from companies order by id");
  if (user && user.role === "company") out.companies = db.all("select id, name, slug, industry, coalesce(industry || ' · ' || name, name) label from companies where id = ?", user.company_id);
  return out;
});

// public sign-up
on("GET", "/api/public/company/:slug", async ({ p }) => {
  const c = E.companyBySlug(p.slug); need(c, 404, "No such company");
  return { name: c.name, sells: c.sells, slug: c.slug, plans: E.plans(c.id).filter((x) => x.open).map((x) => ({ id: x.id, name: x.name, base_cents: x.base_cents, items: x.items.map((i) => ({ name: i.item_name, unit: i.item_unit, included: i.included, unit_cents: i.unit_cents })) })) };
});
on("POST", "/api/public/signup/:slug", async ({ p, body, req }) => serial(() => E.signup(p.slug, body, origin(req))));
on("GET", "/api/public/finish", async ({ q }) => {
  const r = await serial(() => E.finishSignup(q.session));
  const u = db.get("select * from users where email = ?", r.email);
  const sid = require("crypto").randomBytes(24).toString("hex");
  db.run("insert into sessions(id, user_id, expires) values(?,?,?)", sid, u.id, Math.floor(Date.now() / 1000) + 7 * 86400);
  return { data: { customer_id: r.customer_id }, headers: { "Set-Cookie": auth.sessionCookie(sid) } };
});

// a company's own app sends usage here, with its API key
on("POST", "/api/v1/usage", async ({ req, body }) => {
  const cid = auth.companyFromApiKey(req); need(cid, 401, "Send your UnitIQ API key as: Authorization: Bearer uiq_test_...");
  return serial(() => E.ingest(cid, body));
});

// admin
on("GET", "/api/admin/overview", async ({ user }) => { need(isAdmin(user), 403, "Admins only"); return { companies: E.adminOverview(), fee: db.setting("fee", {}) }; });
on("GET", "/api/admin/logins", async ({ user }) => { need(isAdmin(user), 403, "Admins only"); return db.all("select u.email, u.name, u.role, c.name company from users u left join companies c on c.id = u.company_id order by u.role, c.name, u.email"); });
on("POST", "/api/admin/companies", async ({ user, body }) => {
  need(isAdmin(user), 403, "Admins only");
  need(body.name && body.unit && body.finance_email && String(body.finance_password || "").length >= 8, 400, "Fill in the name, the unit, and a finance login with a password of 8 or more characters");
  const cid = createCompany(companyFromForm(body), body.finance_password);
  await serial(() => E.setupCompanyStripe(cid));
  return { id: cid };
});
// Guided scenarios for the login page (test modes only: UnitIQ never runs on live keys)
// The phone demo: every customer that has a login, with what they last heard from us. Demo data only.
on("GET", "/api/public/phone", async () => {
  const rows = db.all(`select c.id, c.name, c.email, c.country, c.status, c.pending, c.lang, c.use_case, co.name company, co.industry, co.sells, p.name plan, p.base_cents
    from customers c join users u on u.customer_id = c.id join companies co on co.id = c.company_id left join plans p on p.id = c.plan_id order by co.id, c.id`);
  return { password: "Password@123", customers: rows.map((r) => {
    const last = db.get("select subject, body, sim_at from inbox where customer_id = ? order by coalesce(sim_at, 0) desc, id desc limit 1", r.id);
    const n = db.get("select count(*) n from inbox where customer_id = ?", r.id).n;
    return { id: r.id, name: r.name, email: r.email, country: r.country || "", lang: r.lang || "en", use_case: r.use_case || "", company: r.company, industry: r.industry || r.sells || "", plan: r.plan || "", base_cents: r.base_cents || 0,
      status: r.status, pending: !!r.pending, messages: n, last: last ? { subject: last.subject, body: last.body, sim_at: last.sim_at } : null };
  }) };
});
// The login page's quick starts: every client with its finance login, and the customers an upgrade would save money. Demo data only.
on("GET", "/api/public/journeys", async () => {
  const companies = [], upgrades = [];
  for (const c of db.all("select id, name, industry, sells from companies order by id")) {
    const fin = db.get("select email from users where role = 'company' and company_id = ? order by id limit 1", c.id);
    const o = E.overview(c.id), plansBy = Object.fromEntries(E.plans(c.id).map((p) => [p.id, p]));
    companies.push({ id: c.id, name: c.name, industry: c.industry || c.sells || "", email: fin ? fin.email : null, customers: o.customers.length });
    for (const x of o.customers) {
      const mv = x.decision.move, to = mv && plansBy[mv.plan_id];
      if (!mv || mv.kind !== "cheaper" || !to || to.base_cents <= x.plan.base_cents || x.pending) continue;
      const u = db.get("select u.email, cu.lang, cu.use_case, cu.country from users u join customers cu on cu.id = u.customer_id where u.customer_id = ?", x.id);
      if (!u) continue;
      upgrades.push({ company_id: c.id, company: c.name, industry: c.industry || c.sells || "", financeEmail: fin ? fin.email : null, id: x.id, name: x.name, email: u.email, lang: u.lang || "en", country: u.country || "", use_case: u.use_case || "", from: x.plan.name, to: to.name, saves: mv.saves });
    }
  }
  // client by client, the two biggest savings each, so every industry gets a turn
  const per = {};
  const picked = upgrades.sort((a, b) => a.company_id - b.company_id || b.saves - a.saves).filter((u) => /^Northgate/.test(u.name) || (per[u.company_id] = (per[u.company_id] || 0) + 1) <= 2);
  return { password: "Password@123", companies, upgrades: picked };
});
on("GET", "/api/public/scenarios", async () => {
  const S = JSON.parse(fs.readFileSync(path.join(__dirname, "seed", "scenarios.json"), "utf8"));
  const co = (slug) => db.get("select id from companies where slug = ?", slug);
  const out = [];
  for (const s of S.scenarios) {
    let go = "#/", ok = true;
    const [kind, rest] = s.go.split(":");
    if (kind === "library") go = "#/admin/library";
    else if (kind === "company") { const [slug, page] = rest.split("/"); const c = co(slug); if (!c) ok = false; else go = `#/c/${c.id}${page ? "/" + page : ""}`; }
    else if (kind === "me") { const cu = db.get("select id from customers where email = ?", s.email); if (!cu) ok = false; else go = `#/me/${cu.id}`; }
    else if (kind === "join") go = `/join/${rest}`;
    if (s.email && !db.get("select 1 from users where email = ?", s.email)) ok = false;
    if (ok) out.push({ title: s.title, who: s.who, email: s.email, go, steps: s.steps });
  }
  return { password: S.password, scenarios: out };
});

// The industry library: one ready company per usage-priced idea in the organisers' lists
const library = () => JSON.parse(fs.readFileSync(path.join(__dirname, "seed", "industries.json"), "utf8"));
on("GET", "/api/admin/library", async ({ user }) => {
  need(isAdmin(user), 403, "Admins only");
  const L = library(), made = db.all("select id, template, slug, name, industry, idea from companies");
  const fmtPrice = (c) => (c >= 100 ? `$${(c / 100).toFixed(2)}` : `${+c.toFixed(3)}¢`);
  return {
    demo: Object.entries(L.demo).map(([slug, [idea, industry]]) => ({ slug, idea, industry, company: made.find((m) => m.slug === slug) || null })),
    templates: L.templates.map((t) => ({
      slug: t.slug, idea: t.idea, track: t.track, industry: t.industry, name: t.name, sells: t.sells,
      bills: t.items.map((i) => `${i.name}: ${fmtPrice(t.plans[0].items[i.key].unit_cents)} per ${i.unit}`),
      costs: t.rates.map((r) => r.label),
      company: made.find((m) => m.template === t.slug) || null,
    })),
  };
});
on("POST", "/api/admin/library/:slug", async ({ user, p, body }) => {
  need(isAdmin(user), 403, "Admins only");
  const t = library().templates.find((x) => x.slug === p.slug);
  need(t, 404, "No such industry");
  const pw = String(body.password || "");
  need(!pw || pw.length >= 8, 400, "Passwords need 8 or more characters");
  return serial(async () => {
    let slug = t.slug, n = 2;
    while (db.get("select 1 from companies where slug = ?", slug)) slug = `${t.slug}-${n++}`;
    const def = { ...t, slug, finance: { email: `finance@${slug}.example`, name: `${t.name} finance` } };
    const cid = createCompany(def, pw || null);
    await E.setupCompanyStripe(cid);
    const plans = E.plans(cid);
    for (const cu of t.customers) {
      const pl = plans.find((x) => x.key === cu.plan);
      await E.addCustomer(cid, { ...cu, email: slug === t.slug ? cu.email : cu.email.replace("@", `.${n}@`), plan_id: pl.id, password: pw || undefined }, "setup");
    }
    const days = Math.max(0, Math.min(60, Number(body.days ?? 30)));
    if (days) await E.runDays(cid, days);
    return { id: cid, finance: pw ? def.finance.email : null };
  });
});
on("GET", "/api/admin/fees/:cid", async ({ user, p }) => { need(isAdmin(user), 403, "Admins only"); return E.feesFor(Number(p.cid)); });
on("POST", "/api/admin/fee", async ({ user, body }) => { need(isAdmin(user), 403, "Admins only"); return serial(() => E.billFee(Number(body.company_id), body.month)); });
on("POST", "/api/admin/fee-settings", async ({ user, body }) => {
  need(isAdmin(user), 403, "Admins only");
  const v = { rate: Number(body.rate), floor_cents: Math.round(Number(body.floor_dollars) * 100), cap_cents: Math.round(Number(body.cap_dollars) * 100) };
  need(v.rate > 0 && v.rate < 20 && v.floor_cents >= 0 && v.cap_cents > v.floor_cents, 400, "Check the numbers: a rate between 0 and 20%, and a cap above the minimum");
  db.setSetting("fee", v); return v;
});

// company
on("GET", "/api/c/:cid/overview", async ({ user, p }) => E.overview(companyGuard(user, p.cid)));
on("GET", "/api/c/:cid/insights", async ({ user, p }) => E.insights(companyGuard(user, p.cid)));
on("GET", "/api/c/:cid/customer/:id", async ({ user, p }) => { const cid = companyGuard(user, p.cid); const c = customerGuard(user, p.id); need(c.company_id === cid, 404, "Not this company's customer"); return E.customerDetail(c.id); });
on("POST", "/api/c/:cid/run", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); return serial(() => E.runDays(cid, body.days)); });
on("POST", "/api/c/:cid/customers", async ({ user, p, body }) => {
  const cid = companyGuard(user, p.cid);
  const daily = {}; for (const it of E.items(cid)) daily[it.key] = Number((body.daily || {})[it.key] || 0);
  return serial(() => E.addCustomer(cid, { ...body, profile: { daily } }, user.name)).then((c) => ({ id: c.id }));
});
const custOf = (user, cid, id) => { const c = customerGuard(user, id); need(c.company_id === cid, 404, "Not this company's customer"); return c; };
on("POST", "/api/c/:cid/credit", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); const c = custOf(user, cid, body.customer_id); return serial(() => E.addCredit(c.id, body.cents, body.reason, user.name)).then(() => ({ ok: true })); });
on("POST", "/api/c/:cid/suggest", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); const c = custOf(user, cid, body.customer_id); return serial(() => E.sendSuggestion(c.id, user.name)); });
on("POST", "/api/c/:cid/schedule", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); const c = custOf(user, cid, body.customer_id); return serial(() => E.scheduleMove(c.id, Number(body.plan_id), !!body.coupon, user.name)); });
on("POST", "/api/c/:cid/undo", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); const a = db.get("select company_id from actions where id = ?", body.action_id); need(a && a.company_id === cid, 404, "No such action"); return serial(() => E.undo(Number(body.action_id), user.name)); });
on("GET", "/api/c/:cid/plans", async ({ user, p }) => {
  const cid = companyGuard(user, p.cid);
  return E.plans(cid).map((pl) => ({ ...pl, customers: db.get("select count(*) n from customers where plan_id = ? and status != 'pending_checkout'", pl.id).n, older: E.olderPriceCustomers(cid, pl).length }));
});
on("POST", "/api/c/:cid/plan-test", async ({ user, p, body }) => E.planTest(companyGuard(user, p.cid), Number(body.plan_id), body.change || {}));
on("POST", "/api/c/:cid/item-price", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); return serial(() => E.setItemPrice(cid, Number(body.plan_id), Number(body.item_id), Number(body.unit_cents), user.name)); });
on("POST", "/api/c/:cid/move-current", async ({ user, p, body }) => { const cid = companyGuard(user, p.cid); return serial(() => E.moveToCurrentPrices(cid, Number(body.plan_id), user.name)); });
on("GET", "/api/c/:cid/price-unit", async ({ user, p, q }) => ({ company: E.publicCompany(E.company(companyGuard(user, p.cid))), items: E.priceUnitReport(Number(p.cid), Number(q.days || 30)) }));
on("GET", "/api/c/:cid/rates", async ({ user, p }) => {
  const cid = companyGuard(user, p.cid);
  return { rates: E.rates(cid), checks: db.all("select * from provider_checks where company_id = ? order by id desc limit 10", cid) };
});
on("POST", "/api/c/:cid/rate", async ({ user, p, body }) => E.setRate(companyGuard(user, p.cid), Number(body.rate_id), Number(body.cents), !!body.recompute, user.name));
on("POST", "/api/c/:cid/provider-check", async ({ user, p, body }) => E.providerCheck(companyGuard(user, p.cid), body));
on("GET", "/api/c/:cid/reconcile", async ({ user, p }) => { const cid = companyGuard(user, p.cid); return serial(() => E.reconcile(cid)); });
on("GET", "/api/c/:cid/safety", async ({ user, p }) => {
  const cid = companyGuard(user, p.cid), c = E.company(cid);
  return {
    paused: !!c.paused, mode: MODE(), webhookSecret: !!process.env.STRIPE_WEBHOOK_SECRET, rules: E.trustRules(cid),
    questions: db.all("select q.*, cu.name customer from questions q join customers cu on cu.id = q.customer_id where q.company_id = ? order by q.status = 'open' desc, q.id desc limit 40", cid),
    actions: db.all("select a.*, cu.name customer from actions a left join customers cu on cu.id = a.customer_id where a.company_id = ? order by a.id desc limit 80", cid).map((a) => ({ ...a, undo: db.J(a.undo, null) })),
    events: db.all("select * from stripe_events where company_id = ? or company_id is null order by at desc, rowid desc limit 60", cid),
    calls: db.all("select * from stripe_calls where company_id = ? order by id desc limit 80", cid),
  };
});
on("POST", "/api/c/:cid/pause", async ({ user, p, body }) => {
  const cid = companyGuard(user, p.cid);
  db.run("update companies set paused = ? where id = ?", body.paused ? 1 : 0, cid);
  E.logAction({ company_id: cid, who: user.name, what: body.paused ? "Paused automatic actions" : "Resumed automatic actions" });
  return { paused: !!body.paused };
});
on("POST", "/api/c/:cid/settings", async ({ user, p, body }) => {
  const cid = companyGuard(user, p.cid), c = E.company(cid);
  const n = (k, lo, hi) => { if (body[k] === undefined || body[k] === "") return c[k]; const v = Number(body[k]); need(v >= lo && v <= hi, 400, `${k} must be between ${lo} and ${hi}`); return v; };
  const mode = ["ask", "save", "all"].includes(body.suggest_mode) ? body.suggest_mode : c.suggest_mode;
  const rules = { ...c.rules, ...(body.rules || {}) };
  const simulate = body.simulate === undefined ? c.simulate : body.simulate ? 1 : 0;
  db.run("update companies set target_margin = ?, notice_days = ?, suggest_mode = ?, min_saving_cents = ?, fee_pct = ?, fee_fixed_cents = ?, max_fee_share = ?, rules = ?, simulate = ? where id = ?",
    n("target_margin", 5, 95), n("notice_days", 30, 120), mode, n("min_saving_cents", 0, 100000), n("fee_pct", 0, 20), n("fee_fixed_cents", 0, 500), n("max_fee_share", 1, 50), JSON.stringify(rules), simulate, cid);
  E.logAction({ company_id: cid, who: user.name, what: "Changed company settings" });
  return E.publicCompany(E.company(cid));
});
on("POST", "/api/c/:cid/api-key", async ({ user, p }) => { const cid = companyGuard(user, p.cid); return { key: auth.newApiKey(cid) }; });
on("GET", "/api/c/:cid/api-key", async ({ user, p }) => { const cid = companyGuard(user, p.cid); const k = db.get("select prefix, created_at from api_keys where company_id = ? and revoked = 0", cid); return { key: k || null, items: E.items(cid).map((i) => ({ key: i.key, name: i.name, unit: i.unit, resources: Object.keys(i.recipe.resources || {}) })), customer: db.get("select email from customers where company_id = ? and status = 'active' limit 1", cid) }; });
on("POST", "/api/c/:cid/poll", async ({ user, p }) => { companyGuard(user, p.cid); await serial(() => E.pollEvents()); return { ok: true }; });

// a customer's own billing page (company staff and the admin can open it too)
on("GET", "/api/me/:id", async ({ user, p }) => { const c = customerGuard(user, p.id); const d = await E.customerDetail(c.id); return user.role === "customer" ? forCustomer(d) : d; });
// ---------- messages: the bell, the Messages page, webhooks and the events API ----------
on("GET", "/api/bell", async ({ user, q }) => {
  need(user, 401, "Log in first");
  if (user.role === "customer") {
    const rows = db.all("select id, subject, body, sim_at, read_at, meta from inbox where customer_id = ? order by id desc limit 8", user.customer_id);
    return { unread: db.get("select count(*) n from inbox where customer_id = ? and read_at is null", user.customer_id).n, items: rows.map((r) => ({ ...r, title: r.subject })) };
  }
  const cid = Number(q.cid || user.company_id || 0);
  if (!cid) return { unread: 0, items: [] };
  companyGuard(user, cid);
  return { unread: db.get("select count(*) n from notices where company_id = ? and read_at is null", cid).n, items: db.all("select id, title, body, link, sim_at, read_at from notices where company_id = ? order by id desc limit 8", cid) };
});
on("POST", "/api/bell/read", async ({ user, body }) => {
  need(user, 401, "Log in first");
  if (user.role === "customer") db.run("update inbox set read_at = datetime('now') where customer_id = ? and read_at is null", user.customer_id);
  else { const cid = companyGuard(user, body.cid); db.run("update notices set read_at = datetime('now') where company_id = ? and read_at is null", cid); }
  return { ok: true };
});
on("GET", "/api/c/:cid/messages", async ({ user, p }) => {
  const cid = companyGuard(user, p.cid), c = db.get("select webhook_url, webhook_secret from companies where id = ?", cid);
  return {
    email: N.emailSettings(),
    webhook: { url: c.webhook_url || "", secret: c.webhook_secret || "", testUrl: `http://localhost:${process.env.PORT || 4242}/hooks/test/${cid}` },
    toCustomers: db.all("select i.*, cu.name customer from inbox i left join customers cu on cu.id = i.customer_id where i.company_id = ? order by i.id desc limit 150", cid),
    toTeam: db.all("select n.*, cu.name customer from notices n left join customers cu on cu.id = n.customer_id where n.company_id = ? order by n.id desc limit 150", cid),
    toTools: db.all("select * from events_out where company_id = ? order by id desc limit 150", cid),
    received: db.all("select * from hook_received where company_id = ? order by id desc limit 30", cid),
  };
});
on("POST", "/api/c/:cid/webhook", async ({ user, p, body }) => {
  const cid = companyGuard(user, p.cid);
  let url = String(body.url || "").trim();
  if (body.useTestReceiver) url = `http://localhost:${process.env.PORT || 4242}/hooks/test/${cid}`;
  need(!url || /^https?:\/\//.test(url), 400, "The address must start with http:// or https://");
  const cur = db.get("select webhook_secret from companies where id = ?", cid);
  const secret = cur.webhook_secret || `uiqwh_${require("crypto").randomBytes(18).toString("hex")}`;
  db.run("update companies set webhook_url = ?, webhook_secret = ? where id = ?", url || null, secret, cid);
  return { url, secret };
});
on("POST", "/api/c/:cid/webhook/test", async ({ user, p }) => {
  const cid = companyGuard(user, p.cid);
  const id = N.emit(cid, "test.ping", { message: "A test event from UnitIQ" }, E.company(cid).sim_time);
  await new Promise((r) => setTimeout(r, 400));
  return { status: db.get("select status from events_out where id = ?", id).status };
});
on("GET", "/api/v1/events", async ({ req, q }) => {
  const cid = auth.companyFromApiKey(req); need(cid, 401, "Send your UnitIQ API key as: Authorization: Bearer uiq_test_...");
  const rows = db.all("select * from events_out where company_id = ? and id > ? order by id limit ?", cid, Number(q.after || 0), Math.min(200, Number(q.limit || 50)));
  return { data: rows.map((r) => ({ id: r.id, type: r.type, test_clock_time: r.sim_at, data: JSON.parse(r.payload) })), has_more: rows.length === Math.min(200, Number(q.limit || 50)) };
});
on("GET", "/api/v1/messages", async ({ req, q }) => {
  const cid = auth.companyFromApiKey(req); need(cid, 401, "Send your UnitIQ API key as: Authorization: Bearer uiq_test_...");
  const rows = db.all("select i.id, i.to_email, i.subject, i.body, i.sim_at, i.email_status, cu.name customer from inbox i left join customers cu on cu.id = i.customer_id where i.company_id = ? and i.id > ? order by i.id limit ?", cid, Number(q.after || 0), Math.min(200, Number(q.limit || 50)));
  return { data: rows };
});
on("POST", "/api/me/:id/question", async ({ user, p, body }) => { const c = customerGuard(user, p.id); return serial(async () => E.askQuestion(c.id, body, user.role === "customer" ? c.name : `${user.name} for ${c.name}`)); });
on("POST", "/api/c/:cid/question/:qid", async ({ user, p, body }) => {
  const cid = companyGuard(user, p.cid), q = db.get("select company_id from questions where id = ?", Number(p.qid));
  need(q && q.company_id === cid, 404, "No such question");
  return serial(() => E.answerQuestion(Number(p.qid), body, user.name));
});
on("POST", "/api/me/:id/prefs", async ({ user, p, body }) => { const c = customerGuard(user, p.id); E.setPrefs(c.id, body, user.role === "customer" ? c.name : user.name); return { ok: true }; });
on("POST", "/api/me/:id/upgrade", async ({ user, p, body }) => { const c = customerGuard(user, p.id); return serial(() => E.upgradeNow(c.id, Number(body.plan_id), user.role === "customer" ? c.name : user.name)); });
on("POST", "/api/me/:id/switch", async ({ user, p, body }) => { const c = customerGuard(user, p.id); return serial(() => E.scheduleMove(c.id, Number(body.plan_id), false, user.role === "customer" ? c.name : `${user.name} for ${c.name}`, true)); });
on("POST", "/api/me/:id/use", async ({ user, p, body }) => {
  const c = customerGuard(user, p.id), it = E.items(c.company_id).find((i) => i.id === Number(body.item_id));
  need(it, 400, "Unknown item");
  const n = Math.max(1, Math.min(200, Number(body.count) || 1)), out = [];
  // the same work the company's app would report, with resources drawn from the item's recipe
  for (let k = 0; k < n; k++) {
    const res = {}; for (const [kind, spec] of Object.entries(it.recipe.resources || {})) if (spec.chance === undefined || Math.random() < spec.chance) res[kind] = /tokens|chars/.test(kind) ? Math.round(spec.mean * (it.recipe.qty ? it.recipe.qty.mean : 1)) : +(spec.mean * (it.recipe.qty ? it.recipe.qty.mean : 1)).toFixed(2);
    out.push(await serial(() => E.ingest(c.company_id, { customer_id: c.id, item: it.key, quantity: it.recipe.qty ? it.recipe.qty.mean : 1, resources: res })));
    if (!out[out.length - 1].accepted) break;
  }
  return { sent: out.filter((x) => x.accepted).length, last: out[out.length - 1] };
});
on("POST", "/api/me/:id/pack", async ({ user, p, body, req }) => { const c = customerGuard(user, p.id); return serial(() => E.buyPack(c.id, Number(body.i), origin(req))); });
on("GET", "/api/public/paid", async ({ q }) => serial(() => E.finishPack(String(q.session || ""))));
on("POST", "/api/me/:id/portal", async ({ user, p, req }) => { const c = customerGuard(user, p.id); const s = await serial(() => E.portal(c.id, origin(req))); return { url: s.url }; });

// ---------- the server ----------
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    // Stripe's messages
    if (req.method === "POST" && u.pathname === "/webhook") {
      const raw = await readBody(req);
      const ok = await E.handleWebhook(raw, req.headers["stripe-signature"], serial);
      return send(res, ok ? 200 : 400, ok ? { received: true } : { error: "bad signature" });
    }
    // UnitIQ's own test receiver: stands in for a company's tool, so you can see what it would get
    const tr = /^\/hooks\/test\/(\d+)$/.exec(u.pathname);
    if (req.method === "POST" && tr) {
      const raw = await readBody(req), c = db.get("select id, webhook_secret from companies where id = ?", Number(tr[1]));
      need(c, 404, "No such company");
      const okSig = N.checkSignature(c.webhook_secret || "", raw, req.headers["unitiq-signature"]);
      db.run("insert into hook_received(company_id, body, signature_ok) values(?,?,?)", c.id, raw.slice(0, 20000), okSig ? 1 : 0);
      return send(res, okSig ? 200 : 400, okSig ? { received: true } : { error: "bad signature" });
    }
    // pretend Stripe's own pages (mock mode only)
    if (u.pathname.startsWith("/stripe-mock/")) {
      need(MODE() === "mock", 404, "Not in mock mode");
      const mock = require("./lib/stripe/mock");
      const [, , kind, id] = u.pathname.split("/");
      if (kind === "checkout" && req.method === "GET") return html(res, 200, mock.checkoutPage(id));
      if (kind === "checkout" && req.method === "POST") {
        const form = formBody(await readBody(req));
        try { const to = await serial(async () => mock.completeCheckout(id, form)); res.writeHead(303, { Location: to }); return res.end(); }
        catch (e) { return html(res, 402, mock.checkoutPage(id, e.message)); }
      }
      if (kind === "portal" && req.method === "GET") return html(res, 200, mock.portalPage(id));
      if (kind === "portal" && req.method === "POST") { const form = formBody(await readBody(req)); await serial(async () => mock.portalUpdateCard(id, form)); res.writeHead(303, { Location: `/stripe-mock/portal/${id}` }); return res.end(); }
      if (kind === "invoice") return html(res, 200, mock.invoicePage(id));
      throw new HttpError(404, "Not found");
    }
    if (u.pathname.startsWith("/api/")) {
      const user = auth.userFromRequest(req);
      for (const [m, re, fn] of R) {
        const mm = req.method === m && u.pathname.match(re);
        if (!mm) continue;
        const raw = req.method === "POST" ? await readBody(req) : "";
        let body = {};
        if (raw) { try { body = JSON.parse(raw); } catch { throw new HttpError(400, "The request body must be JSON"); } }
        const out = await fn({ req, user, p: mm.groups || {}, q: Object.fromEntries(u.searchParams), body });
        if (out && out.data !== undefined && out.headers) return send(res, 200, out.data, out.headers);
        return send(res, 200, out === undefined ? { ok: true } : out);
      }
      throw new HttpError(404, "Unknown address");
    }
    // the app's own files; every other address loads the app
    let f = path.normalize(path.join(PUB, decodeURIComponent(u.pathname)));
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, "index.html");
    res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : 400;
    if (code >= 500 || !(e instanceof HttpError || e.stripe || code === 400)) console.error(e);
    send(res, code, { error: e.message });
  }
});

function start() {
  db.open();
  if (!db.setting("setup", null)) console.log("\nThe database is empty. Run  node setup.js  first (or double-click SETUP.cmd).\n");
  E.wireMock(serial);
  if (MODE() !== "mock" && !process.env.STRIPE_WEBHOOK_SECRET) {
    // without a webhook secret, read Stripe's events list every 15 seconds instead
    setInterval(() => serial(() => E.pollEvents()).catch((e) => console.error("Reading Stripe events:", e.message)), 15000).unref();
  }
  server.on("error", (e) => {
    if (e.code === "EADDRINUSE") console.log(`\nUnitIQ is already running in another window (port ${PORT} is busy). Close that window, then try again.\n`);
    else console.log(`\nCould not start: ${e.message}\n`);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    E.renamePortal().catch(() => {});
    console.log(`\nUnitIQ is running (${MODE() === "mock" ? "pretend Stripe" : "Stripe sandbox"}).`);
    console.log(`  On this computer:              http://localhost:${PORT}`);
    const urls = phoneUrls();
    if (urls.length) console.log(`  On a phone on the same Wi-Fi:   ${urls.join("   or   ")}`);
    console.log("  Stop it: press Ctrl+C in this window\n");
  });
  server.on("error", (e) => {
    if (e.code === "EADDRINUSE") console.error(`\nPort ${PORT} is busy. UnitIQ may already be running in another window. Close it, or set PORT=4343 in .env.\n`);
    else console.error(e);
    process.exit(1);
  });
}
if (require.main === module) start();
module.exports = { server, start };
