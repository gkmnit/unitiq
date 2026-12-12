// UnitIQ screens. Every figure comes from the server; nothing here is stored in the page.
"use strict";
const app = document.getElementById("app"), topEl = document.getElementById("top"), sbx = document.getElementById("sbx");
let ME = { user: null }, CTX = { company: null };
const flag = (cc) => (/^[A-Z]{2}$/.test(cc || "") ? String.fromCodePoint(...[...cc].map((ch) => 127397 + ch.charCodeAt(0))) : "");

// ---------- small helpers ----------
const money = (c) => (c < 0 ? "-" : "") + "$" + (Math.abs(c || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (c) => (Math.abs(c) < 100 ? `${+Number(c).toFixed(c < 1 ? 3 : c < 10 ? 2 : 1)}¢` : money(c));
const nf = (n, d = 0) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: d });
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]);
const day = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
const simWhen = (x) => (x.sim_at ? `${day(x.sim_at)}` : when(x.at));
const when = (s) => { const d = new Date(String(s).replace(" ", "T") + (String(s).includes("Z") ? "" : "Z")); return isNaN(d) ? s : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); };
const pct = (n) => (n === null || n === undefined ? "" : `${n}%`);
const perUnit = (r) => (r.per === 1 ? esc(String(r.unit_label).replace(/s$/, "")) : `${nf(r.per)} ${esc(r.unit_label)}`);
const pl = (w) => (/(s|x|z|ch|sh)$/.test(w) ? w + "es" : w + "s");
const plural = (n, w) => `${nf(n, 1)} ${Math.round(n * 10) / 10 === 1 ? w : pl(w)}`;

async function api(path, body) {
  const r = await fetch(path, body !== undefined ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers: { Accept: "application/json" } });
  let d = {};
  try { d = await r.json(); } catch {}
  if (r.status === 401) { ME.user = null; render(); throw new Error(d.error || "Please log in"); }
  if (!r.ok) throw new Error(d.error || "Something went wrong");
  return d;
}
function toast(t, ms = 4200) { const el = document.getElementById("toast"); el.textContent = t; el.style.display = "block"; clearTimeout(toast.h); toast.h = setTimeout(() => (el.style.display = "none"), ms); }
const badge = (s, tone) => `<span class="bd ${tone || (/Losing|Low|failed/.test(s) ? "rd" : /Save|Moving/.test(s) ? "gr" : /used|Past/.test(s) ? "am" : "")}">${esc(s)}</span>`;
const go = (h) => { if (location.hash === h) render(); else location.hash = h; };
const val = (id) => (document.getElementById(id) || {}).value;

// ---------- frame: top bar and navigation ----------
function frame(companyId, brandName) {
  const u = ME.user;
  const c = companyId && (ME.companies || []).find((x) => x.id === Number(companyId));
  const h = location.hash || "#/";
  const link = (href, t, exact) => `<a href="${href}" class="${h === href || (!exact && href !== "#/" && href.length > 4 && h.startsWith(href + "/")) ? "on" : ""}">${t}</a>`;
  let nav = "";
  if (u.role === "admin") nav += link("#/", "All companies");
  if (c) { const b = `#/c/${c.id}`; nav += link(b, u.role === "admin" ? esc(c.industry || c.name) : "Home", true) + link(`${b}/pricing`, "Pricing") + link(`${b}/costs`, "Costs") + link(`${b}/reconcile`, "Reconcile") + link(`${b}/messages`, "Messages") + link(`${b}/safety`, "Safety") + link(`${b}/settings`, "Settings"); }
  if (u.role === "customer") nav += link(`#/me/${u.customer_id}`, "My billing");
  topEl.hidden = false;
  const ct = u.role === "customer" && CUST_F ? CUST_F.t : null;
  if (ct) nav = link(`#/me/${u.customer_id}`, esc(ct.myBilling));
  topEl.innerHTML = `<a class="brand" href="#/"><span class="logo">U</span><span>${brandName ? esc(brandName) : c && u.role !== "admin" ? esc(c.label || c.name) : "UnitIQ"}<small>${u.role === "admin" ? "Platform admin" : u.role === "company" ? "Finance, powered by UnitIQ" : esc(ct ? ct.billing : "Billing")}</small></span></a>
  <nav>${nav}</nav><span class="row">${c || u.role === "customer" ? `<button class="bell" data-a="bell" aria-label="Messages" title="Messages"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg><b id="bellN" hidden></b></button>` : ""}<span class="mu sm">${esc(u.email)}</span><button class="btn s" data-a="logout">${esc(ct ? ct.logout : "Log out")}</button></span><div id="bellP" class="bellp" hidden></div>`;
  if (c || u.role === "customer") refreshBell(c ? c.id : null);
  scenPanel();
  const co = CTX.company && CTX.company.id === Number(companyId) ? CTX.company : null;
  sbx.innerHTML = `<div class="sbx"><span><b>${ME.mode === "mock" ? "Practice mode (pretend Stripe)" : "Real Stripe, test mode"}</b>${co ? ` · ${esc(co.name)} test clock: <b class="num">${day(co.sim_time)}</b>` : ""}</span>${co && u.role !== "customer" ? `<span class="row"><span class="sm">Move test clock:</span>${[1, 7, 30].map((n) => `<button class="btn s" data-a="run" data-n="${n}" data-c="${co.id}">${n} day${n > 1 ? "s" : ""}</button>`).join("")}</span>` : ""}</div>`;
}
function bare() { topEl.hidden = true; sbx.innerHTML = ME.mode ? `<div class="sbx"><span><b>${ME.mode === "mock" ? "Practice mode (pretend Stripe)" : "Real Stripe, test mode"}</b>. No real money moves.</span></div>` : ""; }

// ---------- log in ----------
const QS = { pw: "Password@123" };
function journeyCard(j, both) {
  return `<div class="jr"><div><small class="mu">${esc(j.industry)} · ${esc(j.company)}</small><br><b>${flag(j.country)} ${esc(j.name)}</b>${j.lang && j.lang !== "en" && I18N.NAMES[j.lang] ? ` <span class="bd pu">${esc(I18N.NAMES[j.lang])}</span>` : ""}
  ${j.use_case ? `<br><small>${esc(j.use_case)}</small>` : ""}<br><span class="gn">${esc(j.from)} → ${esc(j.to)}: saves ${money(j.saves)} this period</span></div>
  <div class="row">${both && j.financeEmail ? `<button class="btn s" data-a="loginas" data-email="${esc(j.financeEmail)}" data-go="#/c/${j.company_id}">Finance view</button>` : ""}<button class="btn s p" data-a="loginas" data-email="${esc(j.email)}" data-go="#/me/${j.id}">Customer view</button></div></div>`;
}
function login() {
  bare();
  app.innerHTML = `<div class="qs"><div class="ph"><div><h1>UnitIQ demo</h1><p>Pick who to be. One tap logs you in. Every login uses the password Password@123.</p></div></div>
  <div class="card"><h2>Upgrade journeys</h2><p class="mu">On the laptop tap <b>Finance view</b>, on the phone tap <b>Customer view</b> for the same customer. Send the suggestion from the dashboard, then upgrade on the phone.</p><div id="qj"><p class="mu">Loading…</p></div></div>
  <div class="card"><h2>Clients: the finance team's view</h2><div id="qc" class="qgrid"><p class="mu">Loading…</p></div></div>
  <div class="qgrid two"><div class="card"><h2>Every customer, on a phone</h2><p class="mu">Over 40 customers, each with their own use case, many in their own language.${ME.phoneUrl ? ` On your iPhone, open <b>${esc(ME.phoneUrl)}</b>` : ""}</p><a class="btn p" href="#/phone">All customers</a></div>
  <div class="card"><h2>UnitIQ owner</h2><p class="mu">Every client at a glance, the industry library and fees.</p><button class="btn" data-a="loginas" data-email="admin@unitiq.local" data-go="#/">Open as admin</button></div></div>
  <div class="card"><h2>Log in with an email</h2><form id="lf" class="lfr"><input id="em" type="email" autocomplete="username" placeholder="Email" required><input id="pw" type="password" autocomplete="current-password" placeholder="Password" required><button class="btn p">Log in</button></form><p id="lerr" class="ng sm" style="margin:8px 0 0"></p></div>
  <div id="scen" class="scen"></div></div>`;
  document.getElementById("lf").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/login", { email: val("em"), password: val("pw") }); ME = await api("/api/me"); location.hash = "#/"; render(); }
    catch (err) { document.getElementById("lerr").textContent = err.message; }
  };
  api("/api/public/journeys").then((d) => {
    QS.pw = d.password;
    document.getElementById("qj").innerHTML = d.upgrades.length ? d.upgrades.map((j) => journeyCard(j, true)).join("") : '<p class="empty">No upgrade stories right now: every customer is on their cheapest plan.</p>';
    document.getElementById("qc").innerHTML = d.companies.filter((c) => c.email).map((c) => `<div class="qc"><b>${esc(c.name)}</b><small class="mu">${esc(c.industry)} · ${nf(c.customers)} customers</small><span class="row"><button class="btn s p" data-a="loginas" data-email="${esc(c.email)}" data-go="#/c/${c.id}">Dashboard</button><button class="btn s" data-a="loginas" data-email="${esc(c.email)}" data-go="#/c/${c.id}/pricing">Pricing plans</button></span></div>`).join("");
  }).catch(() => {});
  api("/api/public/scenarios").then((d) => {
    SCEN.list = d.scenarios; SCEN.pw = d.password;
    document.getElementById("scen").innerHTML = `<h2>Guided scenarios</h2>${d.scenarios.map((s, i) => `<div class="card"><small class="mu">${esc(s.who)}</small><h3 style="margin:2px 0 6px">${i + 1}. ${esc(s.title)}</h3><button class="btn p s" data-a="scen" data-i="${i}">Start</button></div>`).join("")}`;
  }).catch(() => {});
}
// ---------- the client entry page: only the companies, for the public client link ----------
function clients() {
  bare();
  app.innerHTML = `<div class="qs"><div class="ph"><div><h1>UnitIQ for finance teams</h1><p>Pick a company. One tap opens its dashboard. Every login uses the password Password@123.</p></div></div>
  <div class="card"><h2>Companies using UnitIQ</h2><div id="qc" class="qgrid"><p class="mu">Loading…</p></div></div>
  <div class="card"><h2>Customers ready to upgrade</h2><p class="mu">Open the company, send the suggestion, then open the customer link on a phone to upgrade.</p><div id="qj"><p class="mu">Loading…</p></div></div>
  <p class="mu"><a href="#/customer">Go to the customer side</a></p></div>`;
  api("/api/public/journeys").then((d) => {
    document.getElementById("qc").innerHTML = d.companies.filter((c) => c.email).map((c) => `<div class="qc"><b>${esc(c.name)}</b><small class="mu">${esc(c.industry)} · ${nf(c.customers)} customers</small><span class="row"><button class="btn s p" data-a="loginas" data-email="${esc(c.email)}" data-go="#/c/${c.id}">Dashboard</button><button class="btn s" data-a="loginas" data-email="${esc(c.email)}" data-go="#/c/${c.id}/pricing">Pricing plans</button></span></div>`).join("");
    document.getElementById("qj").innerHTML = d.upgrades.length ? d.upgrades.map((j) => journeyCard({ ...j, email: "" }, true).replace(/<button class="btn s p" data-a="loginas" data-email=""[^>]*>Customer view<\/button>/, "")).join("") : '<p class="empty">No upgrade stories right now.</p>';
  }).catch(() => {});
}
// ---------- the phone demo: pick any customer, in any industry, and see their billing as they would ----------
const PHONE = { pw: null };
async function phone() {
  bare();
  const d = await api("/api/public/phone");
  PHONE.pw = d.password;
  const groups = [];
  for (const c of d.customers) { const k = `${c.industry}|${c.company}`; let g = groups.find((x) => x.k === k); if (!g) groups.push((g = { k, industry: c.industry, company: c.company, list: [] })); g.list.push(c); }
  let ups = []; try { ups = (await api("/api/public/journeys")).upgrades; } catch { ups = []; }
  app.innerHTML = `<div class="phone"><h1>Customer phone demo</h1>
  ${ups.length ? `<div class="card"><h2>Upgrade demos</h2>${ups.map((j) => journeyCard(j, false)).join("")}</div>` : ""}
  <p class="mu">${d.customers.length} customers, each with their own use case. Tap one to open their billing page, as they would see it on their phone. On the laptop, keep the admin logged in to watch the company's side.</p>
  ${groups.map((g) => `<h2>${esc(g.industry)} · ${esc(g.company)}</h2>${g.list.map((c) => `<button class="card pc" data-a="tryas" data-email="${esc(c.email)}" data-id="${c.id}">
    <span class="split"><b>${flag(c.country)} ${esc(c.name)}</b><small class="mu">${esc(c.plan)}${c.base_cents ? ` · ${money(c.base_cents)} a month` : ""}</small></span>
    ${c.use_case ? `<span class="lm">${esc(c.use_case)}</span>` : ""}
    <span>${c.lang && c.lang !== "en" && I18N.NAMES[c.lang] ? `<span class="bd pu">${esc(I18N.NAMES[c.lang])}</span> ` : ""}${c.status === "past_due" ? `<span class="bd rd">Payment failed</span> ` : ""}${c.pending ? `<span class="bd gr">Plan change coming</span> ` : ""}</span>
    ${c.last ? `<small class="mu">Last message: ${esc(c.last.subject)} · ${nf(c.messages)} in all</small>` : `<small class="mu">No messages yet</small>`}</button>`).join("")}`).join("")}</div>`;
}

// ---------- guided scenarios ----------
const SCEN = { list: [], pw: "" };
function scenSaved() { try { return JSON.parse(sessionStorage.getItem("mg_scen") || "null"); } catch { return null; } }
function scenPanel() {
  const s = scenSaved(); const el = document.getElementById("scenbar"); if (!el) return;
  el.innerHTML = s ? `<div class="scenbar"><div class="split"><b>Scenario: ${esc(s.title)}</b><button class="lk" data-a="scenend">End</button></div><ol>${s.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol><small class="mu">You are: ${esc(s.who)}. Log out to pick another scenario.</small></div>` : "";
}

// ---------- platform admin ----------
async function adminHome() {
  frame(null);
  const d = await api("/api/admin/overview");
  const all = d.companies, sum = (f) => all.reduce((a, c) => a + f(c), 0);
  const rev = sum((c) => c.totals.revenue), cost = sum((c) => c.totals.cost), fees = sum((c) => c.feeTotal);
  app.innerHTML = `<div class="ph"><div><h1>All companies</h1><p>Each company runs on its own test clock. Figures are for each company's current billing period.</p></div>
  <div class="row"><a class="btn" href="#/admin/logins">Logins</a><a class="btn" href="#/admin/new">Add company</a><a class="btn p" href="#/admin/library">Industry library</a></div></div>
  <div class="ban">One engine for every usage-priced business: AI tokens, audio minutes, GPU seconds or a person's time. The <a href="#/admin/library">industry library</a> starts any idea from the organisers' list as a working company in Stripe.</div>
  <div class="kpis"><div class="kpi"><span>Billed this period</span><b class="num">${money(rev)}</b><small>All companies</small></div><div class="kpi"><span>Their cost to serve</span><b class="num">${money(cost)}</b></div>
  <div class="kpi"><span>Their profit</span><b class="num ${rev - cost < 0 ? "ng" : ""}">${money(rev - cost)}</b><small>${rev ? Math.round(((rev - cost) / rev) * 100) + "% of revenue" : ""}</small></div><div class="kpi"><span>UnitIQ fees</span><b class="num">${money(fees)}</b><small>${d.fee.rate}% · ${money(d.fee.floor_cents)} min · ${money(d.fee.cap_cents)} cap</small></div></div>
  <div class="card list"><h2>Companies</h2><div class="it hd cols-co"><span>Company</span><span class="r">Customers</span><span class="r">Revenue</span><span class="r">Cost</span><span class="r">Profit</span><span class="r">Fees so far</span></div>
  ${all.map((c) => `<a class="it cols-co" href="#/c/${c.id}"><span><b>${esc(c.industry || c.name)}</b>${c.industry ? ` <span class="mu">· ${esc(c.name)}</span>` : ""}<br><small class="mu">${esc(c.sells)}</small></span><span class="r num hide">${c.customers}${c.losing ? ` <span class="bd rd">${c.losing} losing</span>` : ""}</span>
  <span class="r num hide">${money(c.totals.revenue)}</span><span class="r num hide">${money(c.totals.cost)}</span><span class="r num ${c.totals.revenue - c.totals.cost < 0 ? "ng" : ""}">${money(c.totals.revenue - c.totals.cost)}</span><span class="r num hide">${money(c.feeTotal)}</span>
  <span class="keep">${c.customers} customers · revenue ${money(c.totals.revenue)} · cost ${money(c.totals.cost)} · fees ${money(c.feeTotal)}</span></a>`).join("")}</div>
  <div class="card"><h2>UnitIQ's fee</h2><p class="mu">Charged to each company once a month, on what it billed through Stripe.</p>
  <div class="fg"><div><label>Rate (%)</label><input id="fr" type="number" step="0.1" value="${d.fee.rate}"></div><div><label>Minimum per month ($)</label><input id="ff" type="number" value="${d.fee.floor_cents / 100}"></div><div><label>Cap per month ($)</label><input id="fc" type="number" value="${d.fee.cap_cents / 100}"></div></div>
  <div class="row" style="margin-top:12px"><button class="btn" data-a="feeset">Save fee</button>${all.map((c) => `<a class="btn s" href="#/admin/fees/${c.id}">${esc(c.industry || c.name)} fees</a>`).join("")}</div></div>`;
}
async function adminLibrary() {
  frame(null);
  const d = await api("/api/admin/library");
  const card = (t) => `<div class="card"><h3 style="margin:0 0 4px">${esc(t.idea)}</h3>
    <p class="sm"><b>${esc(t.industry)}</b> · ${esc(t.name)}: ${esc(t.sells)}</p><p class="sm">Bills ${t.bills.map(esc).join("; ")}</p><p class="note">Costs it tracks: ${t.costs.map(esc).join(", ")}</p>
    ${t.company ? `<a class="btn s" href="#/c/${t.company.id}">Open</a>` : `<button class="btn s p" data-a="lib" data-slug="${esc(t.slug)}">Try it</button>`}</div>`;
  const tracks = [...new Set(d.templates.map((t) => t.track))];
  app.innerHTML = `<p><a href="#/">All companies</a> / Industry library</p><div class="ph"><div><h1>Industry library</h1><p>${d.templates.length + d.demo.length - 1} usage-priced ideas from the organisers' lists, plus AI writing apps, each a ready company. Try it creates the company in Stripe (meters, prices, plans, test clock), adds three customers abroad and plays 30 days. Rates are examples: each company replaces them with its own.</p></div></div>
  <div class="card"><h2>Already running</h2>${d.demo.map((x) => `<div class="ln"><span><b>${esc(x.industry)}</b><br><small class="mu">${esc(x.idea)}</small></span>${x.company ? `<a class="btn s" href="#/c/${x.company.id}">Open</a>` : ""}</div>`).join("")}</div>
  ${tracks.map((tr) => `<h2 style="margin:18px 0 8px">${esc(tr)}</h2><div class="g2">${d.templates.filter((t) => t.track === tr).map(card).join("")}</div>`).join("")}
  <div class="card"><h2>Not a fit, on purpose</h2><p class="mu">Ideas where the charge doesn't depend on a varying cost per unit: checkout, duties, gifts, tuition, escrow-like flows, and single fixed-price downloads. UnitIQ adds little there.</p></div>`;
}
async function adminFees(cid) {
  frame(null);
  const c = (ME.companies || []).find((x) => x.id === Number(cid)) || { name: "Company" };
  const rows = await api(`/api/admin/fees/${cid}`);
  app.innerHTML = `<p><a href="#/">All companies</a> / ${esc(c.name)} fees</p><div class="ph"><div><h1>${esc(c.name)}: UnitIQ fees</h1><p>By month of the company's test clock, from paid invoices.</p></div></div>
  <div class="card">${rows.length ? rows.map((r) => `<div class="ln"><span><b>${esc(r.month)}</b><br><small class="mu">${r.invoices} invoices paid, ${money(r.billed)} billed</small></span><span><b class="num">${money(r.fee)}</b><br>${r.invoiced ? `<a class="sm" href="${esc(r.invoiced.url)}" target="_blank">Invoice ${esc(r.invoiced.status)}</a>` : `<button class="btn s p" data-a="billfee" data-c="${cid}" data-m="${esc(r.month)}">Bill this fee</button>`}</span></div>`).join("") : '<p class="empty">No paid invoices yet.</p>'}</div>`;
}
async function adminLogins() {
  frame(null);
  const rows = await api("/api/admin/logins");
  app.innerHTML = `<p><a href="#/">All companies</a> / Logins</p><div class="ph"><div><h1>Logins</h1><p>Every account in the database. Passwords are stored as hashes and can't be shown.</p></div></div>
  <div class="card">${rows.map((r) => `<div class="ln"><span><b>${esc(r.email)}</b><br><small class="mu">${esc(r.name)}</small></span><span>${badge(r.role === "admin" ? "Admin" : r.role === "company" ? "Finance" : "Customer", r.role === "admin" ? "pu" : "")}<br><small class="mu">${esc(r.company || "")}</small></span></div>`).join("")}</div>`;
}
function adminNew() {
  frame(null);
  app.innerHTML = `<p><a href="#/">All companies</a> / Add company</p><div class="ph"><div><h1>Add a company</h1><p>Start with one thing it bills for. More items and plans can come later. For a ready-made company from the organisers' list, use the <a href="#/admin/library">industry library</a>.</p></div></div>
  <form class="card" id="nf"><div class="fg">
  <div><label>Industry</label><input id="n_ind" placeholder="Call summaries"></div><div><label>Company name</label><input id="n_name" required placeholder="Acme Voice"></div><div><label>What it sells</label><input id="n_sells" placeholder="Call summaries for clinics"></div>
  <div><label>What it charges for (one unit)</label><input id="n_unit" required placeholder="call"></div><div><label>Cost of one unit, AI or people (cents)</label><input id="n_cost" type="number" step="0.001" value="2"></div>
  <div><label>Plan name</label><input id="n_plan" value="Standard"></div><div><label>Monthly fee ($)</label><input id="n_base" type="number" step="0.01" value="29"></div>
  <div><label>Units included each month</label><input id="n_inc" type="number" value="500"></div><div><label>Price per extra unit (cents)</label><input id="n_price" type="number" step="0.01" value="8"></div>
  <div><label>Card fees: percent</label><input id="n_fp" type="number" step="0.1" value="2.9"></div><div><label>Card fees: fixed (cents)</label><input id="n_ff" type="number" step="1" value="30"></div>
  <div><label>Finance login email</label><input id="n_fe" type="email" required></div><div><label>Finance login password</label><input id="n_fpw" type="password" minlength="8" required></div>
  </div><label class="sw" style="margin-top:8px;font-weight:400"><span><b>Play simulated usage for a demo</b><small>Leave off for a real company: its app sends usage through the API.</small></span><input type="checkbox" id="n_sim" style="width:auto"></label><button class="btn p" style="margin-top:14px">Create company</button></form>`;
  document.getElementById("nf").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/admin/companies", { industry: val("n_ind"), name: val("n_name"), sells: val("n_sells"), unit: val("n_unit"), cost_cents: val("n_cost"), plan_name: val("n_plan"), base_dollars: val("n_base"), included: val("n_inc"), unit_cents: val("n_price"), fee_pct: val("n_fp"), fee_fixed_cents: val("n_ff"), finance_email: val("n_fe"), finance_password: val("n_fpw"), simulate: document.getElementById("n_sim").checked });
      ME = await api("/api/me"); toast("Company created, with its meter and prices in Stripe."); go(`#/c/${r.id}`);
    } catch (err) { toast(err.message); }
  };
}

// ---------- a company's finance screens ----------
// ---------- the company's home dashboard: moves, usage, losses, where requests come from, retention ----------
const ISO_N = { US: 840, GB: 826, DE: 276, FR: 250, IT: 380, ES: 724, PT: 620, NL: 528, BE: 56, IE: 372, SE: 752, NO: 578, DK: 208, FI: 246, PL: 616, CH: 756, AT: 40, CA: 124, MX: 484, BR: 76, AR: 32, CL: 152, CO: 170, PE: 604, AU: 36, NZ: 554, IN: 356, PK: 586, BD: 50, LK: 144, CN: 156, JP: 392, KR: 410, SG: 702, MY: 458, ID: 360, PH: 608, TH: 764, VN: 704, AE: 784, SA: 682, QA: 634, EG: 818, LB: 422, TR: 792, IL: 376, ZA: 710, NG: 566, KE: 404, MA: 504, RU: 643, UA: 804 };
const CNAME = { US: "United States", GB: "United Kingdom", DE: "Germany", FR: "France", IT: "Italy", ES: "Spain", PT: "Portugal", CA: "Canada", MX: "Mexico", BR: "Brazil", AU: "Australia", IN: "India", PK: "Pakistan", AE: "UAE", SA: "Saudi Arabia", LB: "Lebanon", JP: "Japan", SG: "Singapore", NL: "Netherlands", IE: "Ireland", ZA: "South Africa", NG: "Nigeria", KE: "Kenya", EG: "Egypt", TR: "Turkey" };
// a rough tile map, used when the world map cannot load (no internet)
const TILE = { CA: [2, 1], US: [2, 2], MX: [2, 3], CO: [3, 4], PE: [3, 5], BR: [4, 5], AR: [4, 6], CL: [3, 6], IE: [6, 1], GB: [7, 1], NO: [8, 0], SE: [9, 0], FI: [10, 0], PT: [6, 3], ES: [7, 3], FR: [7, 2], BE: [8, 1], NL: [8, 2], DE: [9, 2], DK: [9, 1], PL: [10, 2], CH: [8, 3], AT: [9, 3], IT: [9, 4], UA: [11, 2], RU: [12, 1], TR: [11, 3], MA: [7, 5], EG: [10, 5], LB: [11, 4], IL: [11, 5], SA: [12, 5], AE: [13, 5], QA: [13, 4], NG: [8, 6], KE: [11, 6], ZA: [10, 7], PK: [14, 4], IN: [15, 5], LK: [15, 6], BD: [16, 5], CN: [16, 3], KR: [18, 3], JP: [19, 3], TH: [16, 6], VN: [17, 6], MY: [16, 7], SG: [17, 7], ID: [17, 8], PH: [18, 6], AU: [18, 9], NZ: [20, 10] };
let WORLD = null;
function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); }); }
function world() {
  if (!WORLD) WORLD = (async () => {
    const t = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("slow")), ms))]);
    if (!window.d3) await t(loadScript("https://cdn.jsdelivr.net/npm/d3@7/dist/d3.min.js"), 6000);
    if (!window.topojson) await t(loadScript("https://cdn.jsdelivr.net/npm/topojson-client@3/dist/topojson-client.min.js"), 6000);
    const topo = await t(fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json").then((r) => r.json()), 6000);
    return topojson.feature(topo, topo.objects.countries);
  })().catch((e) => { WORLD = null; throw e; });
  return WORLD;
}
async function drawMap(el, rows) {
  const max = Math.max(1, ...rows.map((r) => r.requests));
  const by = Object.fromEntries(rows.map((r) => [r.country, r]));
  try {
    const geo = await world();
    const W = el.clientWidth || 560, H = Math.round(W * 0.5);
    const proj = d3.geoNaturalEarth1().fitSize([W, H], geo), path = d3.geoPath(proj);
    const byNum = Object.fromEntries(rows.filter((r) => ISO_N[r.country]).map((r) => [String(ISO_N[r.country]).padStart(3, "0"), r]));
    const shapes = geo.features.filter((f) => f.id !== "010").map((f) => { const r = byNum[f.id]; const k = r ? 0.25 + 0.75 * (r.requests / max) : 0; return `<path d="${path(f)}" fill="${r ? `rgba(79,70,229,${k.toFixed(2)})` : "#e6e9ef"}" stroke="#fff" stroke-width="0.5"><title>${esc(f.properties.name)}${r ? `: ${nf(r.requests)} requests` : ""}</title></path>`; }).join("");
    const dots = rows.filter((r) => ISO_N[r.country]).map((r) => { const f = geo.features.find((x) => x.id === String(ISO_N[r.country]).padStart(3, "0")); if (!f) return ""; const [x, y] = path.centroid(f); const rad = 4 + 18 * Math.sqrt(r.requests / max); return `<circle cx="${x}" cy="${y}" r="${rad}" fill="#f97316" fill-opacity="0.55" stroke="#c2410c" stroke-width="1"><title>${esc(CNAME[r.country] || r.country)}: ${nf(r.requests)} requests</title></circle>`; }).join("");
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Where requests come from">${shapes}${dots}</svg>`;
  } catch (e) {
    const cells = Object.entries(TILE).map(([cc, [x, y]]) => { const r = by[cc]; const k = r ? 0.3 + 0.7 * (r.requests / max) : 0; return `<g><rect x="${x * 30}" y="${y * 30}" width="27" height="27" rx="5" fill="${r ? `rgba(79,70,229,${k.toFixed(2)})` : "#e6e9ef"}"><title>${esc(CNAME[cc] || cc)}${r ? `: ${nf(r.requests)} requests` : ""}</title></rect><text x="${x * 30 + 13.5}" y="${y * 30 + 18}" text-anchor="middle" font-size="10" fill="${r && k > 0.55 ? "#fff" : "#5d6475"}">${cc}</text></g>`; }).join("");
    el.innerHTML = `<svg viewBox="0 0 640 340" width="100%" role="img" aria-label="Where requests come from">${cells}</svg>`;
  }
}
function dashboard(d, cid) {
  const r = d.retention, maxLoss = Math.max(1, ...d.losing.map((x) => x.loss)), maxQ = Math.max(1, ...d.usage.map((u) => u.qty)), maxMix = Math.max(1, ...d.planMix.map((p) => p.customers));
  const ring = (pct, color) => { const C = 2 * Math.PI * 42; return `<svg viewBox="0 0 100 100" class="ring"><circle cx="50" cy="50" r="42" fill="none" stroke="#e6e9ef" stroke-width="12"/><circle cx="50" cy="50" r="42" fill="none" stroke="${color}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(C * pct) / 100} ${C}" transform="rotate(-90 50 50)"/><text x="50" y="56" text-anchor="middle" font-size="22" font-weight="700" fill="#1b2130">${pct}%</text></svg>`; };
  const tile = (cls, label, big, sub) => `<div class="st ${cls}"><span>${label}</span><b class="num">${big}</b><small>${sub}</small></div>`;
  const top = d.requests.filter((x) => x.requests).slice(0, 6);
  return `<div class="dash">
  <div class="stats">
    ${tile("up", "Upgraded", `↑ ${nf(d.moves.up)}`, d.moves.savedUp ? `saved them ${money(d.moves.savedUp)} against staying put` : "customers moved to a bigger plan")}
    ${tile("down", "Moved down", `↓ ${nf(d.moves.down)}`, d.moves.savedDown ? `saving them ${money(d.moves.savedDown)} a month` : "to a plan that fits better")}
    ${tile("use", "Used this period", nf(d.usage[0] ? d.usage[0].qty : 0), d.usage[0] ? esc(pl(d.usage[0].unit)) : "")}
    ${tile("loss", "Losing money", nf(d.losing.length), d.losing.length ? `${money(d.lossTotal)} at risk this period` : "no customer below cost")}
    ${tile("pack", "Credit sold", money(d.packs.paid), `${nf(d.packs.n)} pack${d.packs.n === 1 ? "" : "s"}, paid upfront`)}
    ${tile("ret", "Retention", `${r.rate}%`, `${nf(r.active)} of ${nf(d.customers)} customers kept`)}
  </div>
  <div class="card"><div class="split"><h2>What plan moves did to the numbers</h2><small class="mu">This period, for the customers who moved. Their use is the same, so the cost to serve does not change.</small></div>
    <div class="imp">${[["up", "↑ Upgraded", d.moves.up, d.moves.savedUp, d.impact.up], ["down", "↓ Moved down", d.moves.down, d.moves.savedDown, d.impact.down]].map(([k, label, n, saved, x]) => `<div class="im ${k}"><b class="il">${label}: ${nf(n)}</b>
      <div class="ir"><span>Revenue from them</span><b class="num">${money(x.revenue)}</b><small>${saved ? (k === "up" ? `${money(saved)} less than before the move` : `${money(saved)} less a month from their renewal`) : "same as before"}</small></div>
      <div class="ir"><span>Cost to serve</span><b class="num">${money(x.cost)}</b><small>unchanged</small></div>
      <div class="ir"><span>Profit from them</span><b class="num ${x.revenue - x.cost < 0 ? "ng" : "gn"}">${money(x.revenue - x.cost)}</b><small>${x.revenue ? Math.round(((x.revenue - x.cost) / x.revenue) * 100) + "% margin" : ""}</small></div>
      <div class="ir"><span>Customers saved</span><b class="num gn">${money(saved)}</b><small>${k === "up" ? "against staying on the smaller plan" : "a month, so they stay"}</small></div></div>`).join("")}</div></div>
  <div class="card sugs"><div class="split"><h2>Customers who would pay less on another plan</h2><b class="gn">${d.suggestions.length ? `Could save them ${money(d.savesTotal)} this period` : ""}</b></div>
    ${d.suggestions.length ? d.suggestions.map((x) => `<div class="sgrow"><span><b>${flag(x.country)} ${esc(x.name)}</b><br><small class="mu">${esc(x.from)} → <b>${esc(x.to)}</b> ${x.up ? '<span class="bd gr">upgrade</span>' : '<span class="bd am">move down</span>'}</small></span><b class="gn num">saves ${money(x.saves)}</b>
    <span>${x.sent ? '<span class="bd pu">Sent</span> ' : ""}<button class="btn s ${x.sent ? "" : "p"}" data-a="dsug" data-c="${cid}" data-id="${x.id}" data-name="${esc(x.name)}">${x.sent ? "Send again" : "Send suggestion"}</button></span></div>`).join("") : '<p class="empty">Every customer is on the plan that costs them least.</p>'}</div>
  <div class="dgrid">
    <div class="card"><div class="split"><h2>Where requests come from</h2><small class="mu">${nf(d.reqs)} requests this period</small></div><div id="mapbox" class="mapbox"><p class="mu">Drawing the map…</p></div>
      <div class="ctry">${top.map((x) => `<span>${flag(x.country)} ${esc(CNAME[x.country] || x.country)} <b>${nf(x.requests)}</b> <small class="mu">${money(x.revenue)}</small></span>`).join("")}</div></div>
    <div class="card"><h2>Customers losing money</h2>${d.losing.length ? d.losing.map((x) => `<a class="lrow" href="#/c/${cid}/cust/${x.id}"><span class="split"><b>${flag(x.country)} ${esc(x.name)}</b><b class="ng num">-${money(x.loss)}</b></span><span class="lbar"><i style="width:${Math.max(6, (x.loss / maxLoss) * 100)}%"></i></span><small class="mu">${esc(x.plan)}: bill ${money(x.bill)}, cost ${money(x.cost)}${x.fix ? ` · Fix: ${esc(x.fix)}` : ""}</small></a>`).join("") : '<p class="empty">Every customer pays more than they cost to serve.</p>'}</div>
  </div>
  <div class="dgrid three">
    <div class="card"><h2>Usage this period</h2>${d.usage.map((u) => `<div class="hb"><span class="split"><span>${esc(u.name)}</span><b class="num">${nf(u.qty)}</b></span><span class="hbar"><i style="width:${(u.qty / maxQ) * 100}%"></i></span></div>`).join("")}
      <h2 style="margin-top:14px">Plan mix</h2>${d.planMix.map((p) => `<div class="hb"><span class="split"><span>${esc(p.name)}${p.open ? "" : ' <small class="mu">(closed)</small>'}</span><b class="num">${p.customers}</b></span><span class="hbar alt"><i style="width:${(p.customers / maxMix) * 100}%"></i></span></div>`).join("")}</div>
    <div class="card"><h2>Retention</h2><div class="retn">${ring(r.rate, r.rate >= 90 ? "#127a45" : "#d97706")}<div>
      <p><b>${nf(r.warnedNow)}</b> warned before overage this period</p><p><b>${nf(r.helped)}</b> looked after: a warning, a better plan or a credit</p>
      <p><b>${money(r.keptRevenue)}</b> a month from customers we looked after, all still with you</p><p><b>${money(r.given)}</b> given back fairly, <b>${nf(r.answered)}/${nf(r.questions)}</b> questions answered</p>
      ${r.atRisk ? `<p class="am2"><b>${nf(r.atRisk)}</b> with a payment to sort out. Their work keeps running and Stripe retries the card.</p>` : ""}</div></div></div>
    <div class="card"><h2>Recent plan moves</h2>${d.moves.recent.length ? d.moves.recent.map((m) => `<div class="mv"><span class="bd ${m.dir === "up" ? "gr" : "am"}">${m.dir === "up" ? "↑ Up" : "↓ Down"}</span> <b>${esc(m.customer || "")}</b>${m.saves ? ` <b class="gn">saves ${money(m.saves)}</b>` : ""}<br><small class="mu">${esc(m.what)}${m.at ? ` · ${day(m.at)}` : ""}</small></div>`).join("") : '<p class="empty">No plan moves yet. Upgrades and moves from customers show here.</p>'}</div>
  </div></div>`;
}
async function coHome(cid) {
  const o = await api(`/api/c/${cid}/overview`);
  CTX.company = o.company; frame(cid);
  const t = o.totals, prof = t.revenue - t.cost, c = o.company;
  const [plans, ins] = await Promise.all([api(`/api/c/${cid}/plans`), api(`/api/c/${cid}/insights`)]);
  app.innerHTML = `<div class="ph"><div><h1>${esc(c.label)}</h1><p>${esc(c.sells)}. Current billing period, with the pace to period end.${c.idea ? `<br><small>From the organisers' list: ${esc(c.idea)}</small>` : ""}</p></div>
  <div class="row"><a class="btn" href="/join/${esc(c.slug)}" target="_blank">Public sign-up page</a><button class="btn p" data-a="addcust">Add customer</button></div></div>
  ${c.paused ? `<div class="ban am"><b>Automatic actions are paused.</b> <a href="#/c/${cid}/safety">Resume on Safety</a></div>` : ""}
  ${t.openQuestions ? `<div class="ban am"><b>${t.openQuestions} invoice line${t.openQuestions > 1 ? "s" : ""} questioned by customers.</b> Credit or explain ${t.openQuestions > 1 ? "them" : "it"} before the period closes, or UnitIQ credits ${t.openQuestions > 1 ? "them" : "it"} in full. <a href="#/c/${cid}/safety">Answer on Safety</a></div>` : ""}
  <div class="kpis"><div class="kpi"><span>Revenue so far</span><b class="num">${money(t.revenue)}</b><small>Pace ${money(t.projRevenue)}</small></div>
  <div class="kpi"><span>Cost so far</span><b class="num">${money(t.cost)}</b><small>Pace ${money(t.projCost)}</small></div>
  <div class="kpi"><span>Profit</span><b class="num ${prof < 0 ? "ng" : ""}">${money(prof)}</b><small>${t.revenue ? Math.round((prof / t.revenue) * 100) + "% of revenue, target " + c.target_margin + "%" : ""}</small></div>
  <div class="kpi"><span>Given back</span><b class="num">${money(t.given)}</b><small>Credits to customers</small></div></div>
  ${dashboard(ins, cid)}
  <div id="addbox"></div>
  <div class="card list"><h2>Customers</h2><div class="it hd cols-cust"><span>Customer</span><span>Status</span><span class="r">Revenue</span><span class="r">Cost</span><span class="r">Profit</span><span class="r">Pace</span><span>Next step</span></div>
  ${o.customers.map((x) => `<a class="it cols-cust" href="#/c/${cid}/cust/${x.id}"><span><b>${esc(x.name)}</b><br><small class="mu">${esc(x.plan.name)}${x.country ? ` · ${esc(x.country)}` : ""}</small></span><span>${badge(x.decision.status, x.decision.tone)}</span>
  <span class="r num hide">${money(x.bill)}</span><span class="r num hide">${money(x.cost)}</span><span class="r num hide ${x.bill - x.cost < 0 ? "ng" : ""}">${money(x.bill - x.cost)}</span><span class="r num hide">${money(x.projBill)}</span>
  <span class="hide"><small>${x.decision.move ? esc(x.decision.move.text) : '<span class="mu">Nothing to do</span>'}</small></span>
  <span class="keep">Revenue ${money(x.bill)} · cost ${money(x.cost)} · Profit <b class="${x.bill - x.cost < 0 ? "ng" : ""}">${money(x.bill - x.cost)}</b>${x.decision.move ? ` · ${esc(x.decision.move.text)}` : ""}</span></a>`).join("") || '<p class="empty">No customers yet. Add one here, or share the public sign-up page.</p>'}</div>
  <p class="note">${c.simulate ? "The test clock buttons at the top play whole days: each customer's simulated usage is costed from the cost table and sent to Stripe, then the clock moves on. Invoices appear at each period end." : "No simulated usage here: this company's app sends each piece of work through the usage API (the key is in Settings). The test clock buttons only move time, so renewals and invoices happen."}</p>`;
  CTX.plans = plans;
  const mb = document.getElementById("mapbox"); if (mb) drawMap(mb, ins.requests);
}
function addCustomerForm(cid) {
  const box = document.getElementById("addbox"); if (!box) return;
  const p = CTX.plans || [];
  const its = [...new Map(p.flatMap((x) => x.items).map((i) => [i.item_id, i])).values()];
  box.innerHTML = `<form class="card" id="acf"><h2>Add a customer</h2><div class="fg"><div><label>Name</label><input id="a_n" required></div><div><label>Email</label><input id="a_e" type="email" required></div>
  <div><label>Country (2 letters)</label><input id="a_c" maxlength="2" placeholder="US"></div><div><label>Plan</label><select id="a_p">${p.filter((x) => x.open).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</select></div>
  ${its.map((i) => `<div><label>Simulated use per day: ${esc(i.item_name)}</label><input id="a_d_${esc(i.item_key)}" type="number" step="0.1" value="1"></div>`).join("")}
  <div><label>Test card</label><select id="a_card"><option value="ok">4242: payments work</option><option value="fail">0341: payments fail</option></select></div><div><label>Login password for this customer (optional)</label><input id="a_pw" type="password" minlength="8"></div></div>
  <div class="row" style="margin-top:12px"><button class="btn p">Create in Stripe</button><button type="button" class="btn" data-a="closeadd">Cancel</button></div></form>`;
  document.getElementById("acf").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const daily = Object.fromEntries(its.map((i) => [i.item_key, Number(val(`a_d_${i.item_key}`) || 0)]));
      const r = await api(`/api/c/${cid}/customers`, { name: val("a_n"), email: val("a_e"), country: (val("a_c") || "").toUpperCase(), plan_id: val("a_p"), card: val("a_card"), password: val("a_pw") || undefined, daily });
      toast("Customer created with a subscription in Stripe."); go(`#/c/${cid}/cust/${r.id}`);
    } catch (err) { toast(err.message); }
  };
}

async function coCustomer(cid, id) {
  const [o, d] = await Promise.all([api(`/api/c/${cid}/overview`), api(`/api/c/${cid}/customer/${id}`)]);
  CTX.company = o.company; frame(cid);
  const dec = d.decision, prof = d.bill - d.cost, pv = d.preview || {}, itemName = (iid) => (d.items.find((i) => i.id === Number(iid)) || {}).unit || "unit";
  const mx = Math.max(1, ...d.days.map((x) => x.cost));
  app.innerHTML = `<p><a href="#/c/${cid}">Customers</a> / ${esc(d.name)}</p>
  <div class="ph"><div><h1>${esc(d.name)}</h1><p>${esc(d.email)} · ${esc(d.country || "")} · <a href="#/me/${d.id}">Their billing page</a></p></div>
  <div class="row">${badge(dec.status, dec.tone)}<button class="btn" data-a="credit" data-id="${d.id}">Add credit</button>${dec.move ? `<button class="btn p" data-a="${dec.move.kind === "retire" ? "retire" : "suggest"}" data-id="${d.id}" data-plan="${dec.move.plan_id}">${dec.move.kind === "retire" ? "Schedule the move" : "Send suggestion"}</button>` : ""}</div></div>
  <div class="kpis"><div class="kpi"><span>Revenue so far</span><b class="num">${money(d.bill)}</b><small>Pace ${money(d.projBill)}</small></div><div class="kpi"><span>Cost so far</span><b class="num">${money(d.cost)}</b><small>${d.economy ? "Economy mode on" : "Standard models"}</small></div>
  <div class="kpi"><span>Profit</span><b class="num ${prof < 0 ? "ng" : ""}">${money(prof)}</b><small>${dec.margin === null ? "" : `${dec.margin}% at this pace`}</small></div><div class="kpi"><span>Period</span><b class="num" style="font-size:16px">${day(d.periodStart)}</b><small>to ${day(d.periodEnd)}</small></div></div>
  <div class="g2"><div>
  ${dec.reason ? `<div class="card"><h2>Recommendation</h2><p>${esc(dec.reason)}</p>${dec.move ? `<p class="mu" style="margin:0">${esc(dec.move.text)}</p>` : ""}</div>` : ""}
  <div class="card"><h2>Plan and use</h2><div class="kv"><span>Plan</span><span>${esc(d.plan.name)}${d.plan.base_cents ? `, ${money(d.plan.base_cents)} a month` : ""}${d.plan.open ? "" : " (closed to new customers)"}</span>
  ${d.plan.items.map((i) => `<span>${esc(i.name)}</span><span>${nf(d.qty[i.item_id] || 0, 1)} used${i.included ? ` of ${nf(i.included)} included` : ""}, then ${cents(i.unit_cents)} each. Pace ${nf(d.projQty[i.item_id] || 0)}</span>`).join("")}
  ${d.pending ? `<span>Next</span><span>Moves to ${esc(d.pending.planName)} on ${day(d.pending.at)}</span>` : ""}${d.cap_cents ? `<span>Spending cap</span><span>${money(d.cap_cents)} a month</span>` : ""}
  <span>Stripe</span><span><code>${esc(d.stripe.customer || "")}</code> <code>${esc(d.stripe.subscription || "")}</code></span></div></div>
  <div class="card"><h2>What they cost this period</h2>${d.costByKind.length ? d.costByKind.map((k) => `<div class="ln"><span>${esc(k.label)}<br><small class="mu">${nf(k.qty, 1)} ${esc(k.unit || "")}</small></span><span class="num">${money(k.cents)}</span></div>`).join("") + `<div class="ln tot"><span>Total, including failed attempts</span><span class="num">${money(d.cost)}</span></div>` : '<p class="empty">No usage this period yet.</p>'}</div>
  <div class="card"><h2>Next invoice, from Stripe</h2>${pv.error ? `<p class="ng">${esc(pv.error)}</p>` : pv.lines ? pv.lines.map((l) => `<div class="ln"><span>${esc(l.text)}</span><span class="num">${money(l.amount)}</span></div>`).join("") + (pv.discount ? `<div class="ln"><span>Discount</span><span class="num">${money(-pv.discount)}</span></div>` : "") + (pv.credits ? `<div class="ln"><span>Credits applied</span><span class="num">${money(-pv.credits)}</span></div>` : "") + `<div class="ln tot"><span>Stripe's total</span><span class="num">${money(pv.total)}</span></div>` : '<p class="empty">No subscription yet.</p>'}
  <p class="note" style="margin:8px 0 0">Stripe adds next period's monthly fee and this period's usage so far.</p></div>
  </div><div>
  <div class="card"><h2>Daily cost</h2>${d.days.length ? `<div class="days" role="img" aria-label="Daily cost">${d.days.map((x) => `<i title="${day(x.day)}: ${money(x.cost)}" style="height:${Math.max(3, (x.cost / mx) * 100)}%"></i>`).join("")}</div>
  ${(d.questions || []).length ? `<div class="card"><h2>Questioned lines</h2>${d.questions.map((q) => qRow(q, cid, true)).join("")}</div>` : ""}<p class="note" style="margin:6px 0 0">${d.days.length} days this period</p>` : '<p class="empty">Nothing yet.</p>'}</div>
  <div class="card"><h2>Invoices</h2>${d.invoices.length ? d.invoices.map((i) => `<div class="ln"><span><a href="${esc(i.url)}" target="_blank">${esc(i.number || i.stripe_id)}</a><br><small class="mu">${day(i.created)}</small></span><span class="num">${money(i.total)}<br>${badge(i.status, i.status === "paid" ? "gr" : "rd")}</span></div>`).join("") : '<p class="empty">None yet.</p>'}</div>
  <div class="card"><h2>Log</h2>${d.actions.length ? d.actions.map((a) => `<div class="msg">${esc(a.what)}<small>${simWhen(a)} · ${esc(a.who || "")}${a.undone_at ? " · undone" : ""}</small>${a.undo && !a.undone_at ? `<button class="btn s" data-a="undo" data-id="${a.id}" data-c="${cid}">Undo</button>` : ""}</div>`).join("") : '<p class="empty">Nothing yet.</p>'}</div>
  <div class="card"><h2>Emails sent</h2>${mails(d.inbox)}</div></div></div>`;
  void itemName;
}

async function coPricing(cid) {
  const [o, pu, plans] = await Promise.all([api(`/api/c/${cid}/overview`), api(`/api/c/${cid}/price-unit?days=30`), api(`/api/c/${cid}/plans`)]);
  CTX.company = o.company; CTX.plans = plans; frame(cid);
  const c = pu.company;
  // the plans up front: what each costs, who is on it, what it earns, and who would be better off on it
  const bp = {}, get = (id) => (bp[id] = bp[id] || { n: 0, rev: 0, profit: 0, into: 0 });
  for (const x of o.customers) { const b = get(x.plan.id); b.n++; b.rev += x.projBill; b.profit += x.projBill - x.projCost; if (x.decision.move && x.decision.move.kind === "cheaper") get(x.decision.move.plan_id).into++; }
  app.innerHTML = `<div class="ph"><div><h1>Pricing plans</h1><p>Your plans as customers see them, with who is on each and what it earns this period at their pace.</p></div></div>
  <div class="pgrid">${plans.map((p) => { const b = get(p.id); return `<div class="pcard ${p.open ? "" : "closed"}"><div class="split"><b class="pn">${esc(p.name)}</b>${p.open ? "" : '<span class="bd">Closed</span>'}</div>
    <div class="big">${p.base_cents ? `${money(p.base_cents)} <small class="mu">a month</small>` : 'Pay as you go'}</div>
    <ul class="pi">${p.items.map((i) => `<li>${i.included ? `${nf(i.included)} ${esc(pl(i.item_unit))} included, then ` : ""}${cents(i.unit_cents)} per ${esc(i.item_unit)}</li>`).join("")}</ul>
    <div class="pst"><span><b>${b.n}</b> customer${b.n === 1 ? "" : "s"}</span><span><b>${money(b.rev)}</b> billed</span><span class="${b.profit < 0 ? "ng" : "gn"}"><b>${money(b.profit)}</b> profit</span></div>
    ${b.into ? `<span class="bd gr">${b.into} customer${b.into === 1 ? "" : "s"} would save by moving here</span>` : ""}</div>`; }).join("")}</div>
  <h2 style="margin-top:22px">What one unit really costs</h2><p class="mu">The price that keeps your ${c.target_margin}% target after card fees, and a safe way to change it.</p>
  ${pu.items.map((r) => unitCard(r, c, cid)).join("")}
  <h2 style="margin-top:22px">Plan details and Stripe prices</h2>
  ${plans.map((p) => `<div class="card"><div class="split"><div><h2 style="margin:0">${esc(p.name)} ${p.open ? "" : '<span class="bd">Closed to new customers</span>'}</h2><p class="mu" style="margin:0">${p.base_cents ? `${money(p.base_cents)} a month` : "No monthly fee"} · ${p.customers} customer${p.customers === 1 ? "" : "s"}</p></div>
  ${p.older ? `<button class="btn s" data-a="movecur" data-c="${cid}" data-plan="${p.id}">Move ${p.older} on older prices to today's</button>` : ""}</div>
  ${p.items.map((i) => `<div class="ln"><span>${esc(i.item_name)}<br><small class="mu">${i.included ? `${nf(i.included)} included, then ` : ""}${cents(i.unit_cents)} per ${esc(i.item_unit)}</small></span><span><code>${esc(i.stripe_price || "")}</code></span></div>`).join("")}
  <details style="margin-top:10px"><summary><b>Test a change on this period's usage</b></summary>
  <div class="fg"><div><label>Monthly fee ($)</label><input id="pt_b_${p.id}" type="number" step="0.01" placeholder="${p.base_cents / 100}"></div><div></div>
  ${p.items.map((i) => `<div><label>${esc(i.item_name)}: price per ${esc(i.item_unit)} (cents)</label><input id="pt_u_${p.id}_${i.item_id}" type="number" step="0.01" placeholder="${i.unit_cents}"></div><div><label>${esc(i.item_name)}: included</label><input id="pt_i_${p.id}_${i.item_id}" type="number" placeholder="${i.included}"></div>`).join("")}</div>
  <div class="row" style="margin-top:10px"><button class="btn" data-a="plantest" data-c="${cid}" data-plan="${p.id}">Show the effect</button></div><div id="ptr_${p.id}"></div></details></div>`).join("")}`;
}
function unitCard(r, c, cid) {
  if (r.empty) return `<div class="card"><h2>${esc(r.item.name)}</h2><p class="empty">No usage in the last 30 days yet. Run some days first.</p></div>`;
  const recBtns = r.current.filter((x) => x.open && Math.abs(x.unit_cents - r.rec) > 1e-9).map((x) => `<button class="btn s p" data-a="setprice" data-c="${cid}" data-plan="${x.plan_id}" data-item="${r.item.id}" data-v="${r.rec}">Use ${cents(r.rec)} on ${esc(x.plan)}</button>`).join("");
  return `<div class="card"><div class="split"><div><h2 style="margin:0">${esc(r.item.name)}</h2><p class="mu">Last 30 days: ${plural(r.units >= 100 ? Math.round(r.units) : r.units, r.item.unit)}, ${nf(r.attempts)} attempts, ${Math.round(r.failRate * 100)}% failed and retried</p></div>
  <div class="r"><span class="mu sm">Real cost of one good ${esc(r.item.unit)}, on average</span><div class="stat num">${cents(r.avgCost)}</div><span class="mu sm">${r.p90 <= r.p50 * 1.05 && r.p50 <= r.avgCost * 1.05 ? `Each one costs about the same.` : `Half cost under ${cents(r.p50)}. ${r.p90 < r.avgCost ? "A few rare ones cost far more." : `1 in 10 costs over ${cents(r.p90)}.`}`}</span></div></div>
  <div class="g2" style="margin-top:6px"><div>
  <h3>Where the cost comes from</h3>${r.drivers.map((x) => `<div class="ln"><span>${esc(x.label)}</span><span class="num">${cents(x.perUnit)} · ${Math.round(x.share * 100)}%</span></div>`).join("")}
  <h3>Today's prices</h3>${r.current.map((x) => `<div class="ln"><span>${esc(x.plan)}${x.included ? `, after ${nf(x.included)} included` : ""}</span><span class="num">${cents(x.unit_cents)} · <span class="${x.margin < c.target_margin ? "ng" : "ok"}">${x.margin}% kept</span></span></div>`).join("")}
  </div><div>
  <h3>Recommended</h3>
  ${r.rec ? `<div class="ln"><span>Price per ${esc(r.item.unit)}</span><span class="num"><b>${cents(r.rec)}</b></span></div>` : `<p class="ng">Card fees and the target leave no room. Lower the target or the fees in Settings.</p>`}
  ${r.safe && r.rec && r.safe > r.rec * 1.15 ? `<div class="ln"><span>The costly 1 in 10 would need</span><span class="num">${cents(r.safe)}</span></div><p class="note">Costs vary a lot from one ${esc(r.item.unit)} to the next. Consider a separate price for big ones.</p>` : ""}
  ${r.drivers[0] && r.drivers[0].share > 0.5 ? `<p class="note">${esc(r.drivers[0].label)} is ${Math.round(r.drivers[0].share * 100)}% of the cost. Cutting it moves the price most.</p>` : ""}
  <div class="ln"><span>Card fees, as a share of each charge</span><span class="num">${(r.feeShare * 100).toFixed(1)}%</span></div>
  <div class="ln"><span>Charge the card when the balance reaches</span><span class="num">${money(r.threshold)}</span></div>
  ${r.pack && r.pack.units >= 5 ? `<div class="ln"><span>Prepaid pack</span><span class="num">${nf(r.pack.units)} for ${money(r.pack.cents)}</span></div>` : ""}
  ${r.plan ? `<div class="ln"><span>Plan for heavy users</span><span class="num">${money(r.plan.cents)} with ${nf(r.plan.included)} included</span></div><p class="note">Customers using more than ${nf(r.plan.breakEven)} a month save on it.</p>` : ""}
  <div class="row" style="margin-top:10px">${recBtns || (r.rec ? `<span class="ok sm">Every open plan already charges ${cents(r.rec)}.</span>` : "")}</div>
  <p class="note">A new price applies to new sign-ups at once. Current customers keep theirs until you move them at a renewal, with ${c.notice_days} days' notice.</p>
  </div></div></div>`;
}

async function coCosts(cid) {
  const [o, d] = await Promise.all([api(`/api/c/${cid}/overview`), api(`/api/c/${cid}/rates`)]);
  CTX.company = o.company; frame(cid);
  app.innerHTML = `<div class="ph"><div><h1>Costs</h1><p>What each kind of work costs this company: AI models, machines and people. Usage is costed with these rates as it arrives.</p></div></div>
  <div class="card"><h2>Cost table</h2><p class="note">Providers charge in different units: tokens for text and images, minutes for speech, characters for voices, seconds for video. People's time counts too. The demo rates are examples: replace them with your own prices, or use the invoice check below.</p>
  ${d.rates.map((r) => `<div class="ln"><span><b>${esc(r.label)}</b>${r.tier !== "standard" ? ` <span class="pill">${esc(r.tier)}</span>` : ""}<br><small class="mu">${esc(r.provider)}</small></span>
  <span class="r"><span class="num">${cents(r.cents)} per ${perUnit(r)}</span><br><button class="btn s" data-a="editrate" data-c="${cid}" data-id="${r.id}" data-v="${r.cents}" data-l="${esc(r.label)}" data-u="${esc(perUnit(r))}">Change</button></span></div>`).join("")}</div>
  <div class="card"><h2>Check against the provider's invoice</h2><p class="mu">Discounts, cached prompts and batch rates make every company's real cost different from the price list. Enter what the provider actually billed and UnitIQ works out the rate you really pay.</p>
  <div class="fg"><div><label>Cost line</label><select id="pc_r">${d.rates.map((r) => `<option value="${r.id}">${esc(r.label)} (${esc(r.tier)})</option>`).join("")}</select></div><div><label>Provider invoice for the last 30 days ($)</label><input id="pc_v" type="number" step="0.01"></div></div>
  <div class="row" style="margin-top:10px"><button class="btn" data-a="pcheck" data-c="${cid}">Compare</button></div><div id="pc_out"></div>
  ${d.checks.length ? `<h3>Earlier checks</h3>${d.checks.map((k) => `<div class="ln"><span>${esc(k.kind)} (${esc(k.tier)}), ${esc(k.period_label)}<br><small class="mu">${when(k.at)}</small></span><span class="num">invoice ${money(k.invoice_cents)} · ours ${money(k.our_cents)}</span></div>`).join("")}` : ""}</div>`;
}

async function coReconcile(cid) {
  const o = await api(`/api/c/${cid}/overview`); CTX.company = o.company; frame(cid);
  app.innerHTML = `<h1>Reconcile</h1><p class="mu">Reading invoices from Stripe…</p>`;
  const rows = await api(`/api/c/${cid}/reconcile`);
  const bad = rows.filter((r) => Math.abs(r.diff) >= 1);
  app.innerHTML = `<div class="ph"><div><h1>Reconcile</h1><p>Each Stripe invoice beside UnitIQ's own figure for the same lines, before credits and discounts.</p></div></div>
  <div class="kpis"><div class="kpi"><span>Invoices checked</span><b>${rows.length}</b></div><div class="kpi"><span>Match to the cent</span><b class="ok">${rows.length - bad.length}</b></div><div class="kpi"><span>Need a look</span><b class="${bad.length ? "ng" : ""}">${bad.length}</b></div><div class="kpi"><span>Credits on invoices</span><b class="num">${money(rows.reduce((a, r) => a + r.credits, 0))}</b></div></div>
  <div class="card">${rows.length ? rows.map((r) => `<div class="ln"><span><b>${esc(r.customer || "")}</b> <a href="${esc(r.url)}" target="_blank">${esc(r.number || "")}</a><br><small class="mu">${day(r.created)} · ${esc((r.reason || "").replace(/_/g, " "))} · Stripe ${money(r.stripe)} · UnitIQ ${money(r.ours)}${r.credits ? ` · credits ${money(r.credits)}` : ""}</small></span><span>${Math.abs(r.diff) < 1 ? '<span class="bd gr">Matched</span>' : `<span class="bd am">${money(r.diff)}</span>`}</span></div>`).join("") : '<p class="empty">No invoices yet. Run days until a billing period ends.</p>'}</div>`;
}

async function coSafety(cid) {
  const [o, d] = await Promise.all([api(`/api/c/${cid}/overview`), api(`/api/c/${cid}/safety`)]);
  CTX.company = o.company; frame(cid);
  app.innerHTML = `<div class="ph"><div><h1>Safety</h1><p>The rules UnitIQ cannot break, customers' questions, what it did by itself, and every call made to Stripe.</p></div></div>
  <div class="card"><h2>Rules it cannot break</h2><p class="mu sm">Written into the code and checked by the automatic tests on every change. A person can't switch them off.</p>${d.rules.map((r) => `<div class="msg"><b>${esc(r.rule)}</b><br>${esc(r.how)}<small>So far: ${esc(r.seen)}</small></div>`).join("")}</div>
  <div class="card"><h2>Questioned invoice lines</h2>${d.questions.length ? d.questions.map((q) => qRow(q, cid, true)).join("") : '<p class="empty">No questions yet. Customers can question any usage line on their billing page before the invoice is final.</p>'}</div>
  <div class="card"><div class="sw"><span><b>Automatic actions are ${d.paused ? "paused" : "on"}</b><small>Pausing stops automatic suggestions, plan moves and best-plan credits. Warnings and grace credits keep running.</small></span><button class="btn ${d.paused ? "p" : ""}" data-a="pause" data-c="${cid}" data-v="${d.paused ? 0 : 1}">${d.paused ? "Resume" : "Pause everything"}</button></div></div>
  <div class="g2"><div class="card"><h2>Action log</h2>${d.actions.length ? d.actions.map((a) => `<div class="msg">${a.customer ? `<b>${esc(a.customer)}:</b> ` : ""}${esc(a.what)}<small>${simWhen(a)} · ${esc(a.who || "")}${a.undone_at ? " · undone" : ""}</small>${a.undo && !a.undone_at ? `<button class="btn s" data-a="undo" data-id="${a.id}" data-c="${cid}">Undo</button>` : ""}</div>`).join("") : '<p class="empty">Nothing yet.</p>'}</div>
  <div class="card"><div class="split"><h2>Stripe messages</h2>${d.mode !== "mock" ? `<button class="btn s" data-a="poll" data-c="${cid}">Check now</button>` : ""}</div>
  <p class="note">${d.mode === "mock" ? "Pretend Stripe signs each message, and UnitIQ checks the signature." : d.webhookSecret ? "Webhooks are checked with your signing secret." : "No webhook secret set, so UnitIQ reads Stripe's event list every 15 seconds."} Repeats are ignored by event ID.</p>
  ${d.events.length ? d.events.map((e) => `<div class="msg"><code>${esc(e.type)}</code> ${esc(e.result)}<small>${when(e.at)} · ${esc(e.via)}</small></div>`).join("") : '<p class="empty">No messages yet.</p>'}</div></div>
  <div class="card"><h2>Stripe calls</h2>${d.calls.map((x) => `<div class="msg"><code>${esc(x.method)} ${esc(x.path)}</code> <span class="bd ${x.status < 300 ? "gr" : "rd"}">${x.status}</span><br>${esc(x.why)}<small>${when(x.at)}${x.obj_id ? " · " + esc(x.obj_id) : ""}</small></div>`).join("")}</div>`;
}

async function coMessages(cid, only) {
  const [o, d] = await Promise.all([api(`/api/c/${cid}/overview`), api(`/api/c/${cid}/messages`)]);
  CTX.company = o.company; frame(cid);
  const all = [
    ...d.toCustomers.map((m) => ({ k: "cust", t: m.sim_at, id: m.id, who: `Email to ${m.customer || m.to_email}`, title: m.subject, body: m.body, status: m.email_status || "Sending" })),
    ...d.toTeam.map((m) => ({ k: "team", t: m.sim_at, id: m.id, who: "To your team (bell)", title: m.title, body: m.body, link: m.link, status: m.read_at ? "Read" : "Unread" })),
    ...d.toTools.map((m) => { const pl = JSON.parse(m.payload || "{}"); return { k: "tools", t: m.sim_at, id: m.id, who: `Event: ${m.type}`, title: pl.subject ? `Email to ${(pl.customer || {}).name}: ${pl.subject}` : pl.title || pl.message || m.type, body: m.payload, status: m.status || "Sending", json: true }; }),
  ].filter((x) => (only ? x.k === only : x.k !== "tools")).sort((a, b) => (b.t || 0) - (a.t || 0) || b.id - a.id).slice(0, 200);
  const tone = { cust: "gr", team: "am", tools: "" };
  const em = d.email;
  app.innerHTML = `<div class="ph"><div><h1>Messages</h1><p>Everything UnitIQ sent, newest first by the test clock: emails to customers, notices to your team, and events to your own tools.</p></div></div>
  <div class="card"><h2>Where they go</h2>
  <div class="msg"><b>Emails to customers</b> ${badge(em.mode === "file" ? "Test files" : em.mode === "resend" && em.ready ? "Live email" : "Off", em.mode === "resend" && em.ready ? "gr" : "am")}<br><span class="sm mu">${em.mode === "file" ? `Saved as .eml files you can open in Outlook or Mail, in the folder data\\mail. To send real emails, put EMAIL_MODE=resend, RESEND_API_KEY and EMAIL_FROM in .env.` : em.mode === "resend" ? (em.ready ? `Sent through Resend from ${esc(em.from)}.` : "Resend chosen, but RESEND_API_KEY or EMAIL_FROM is missing in .env.") : "Switched off (EMAIL_MODE=off)."}</span></div>
  <div class="msg"><b>Notices to your team</b><br><span class="sm mu">Under the bell at the top, for everyone with a ${esc(o.company.name)} login.</span></div>
  <div class="msg"><b>Events to your tools</b><br><span class="sm mu">${d.webhook.url ? `Posted to ${esc(d.webhook.url)}.` : "No webhook address yet: events are stored and readable with your API key."} <a href="#/c/${cid}/settings">Set it in Settings</a></span></div></div>
  <div class="row" style="margin:0 0 10px">${[["", "Emails and notices"], ["cust", "To customers"], ["team", "To your team"], ["tools", "To your tools"]].map(([k, t]) => `<button class="btn s ${(only || "") === k ? "p" : ""}" data-a="msgf" data-c="${cid}" data-k="${k}">${t}</button>`).join("")}</div>
  <div class="card">${all.length ? all.map((x) => `<div class="msg">${badge(x.who, tone[x.k])}<br><b>${esc(x.title)}</b>${x.json ? `<details><summary class="sm">What was sent</summary><pre>${esc(JSON.stringify(JSON.parse(x.body), null, 1))}</pre></details>` : `<br>${esc(x.body)}`}${x.link ? ` <a class="sm" href="${esc(x.link)}">Open</a>` : ""}<small>${x.t ? day(x.t) : ""} · ${esc(x.status)}</small></div>`).join("") : '<p class="empty">Nothing yet. Move the test clock to see messages appear.</p>'}</div>
  ${d.received.length ? `<div class="card"><h2>Received by the test receiver</h2><p class="mu sm">What a company's tool would have received, with the signature checked.</p>${d.received.map((r) => `<div class="msg">${badge(r.signature_ok ? "Signature OK" : "Bad signature", r.signature_ok ? "gr" : "rd")} <code>${esc((JSON.parse(r.body) || {}).type || "")}</code><small>${when(r.at)}</small></div>`).join("")}</div>` : ""}`;
}
async function coSettings(cid) {
  const [o, k] = await Promise.all([api(`/api/c/${cid}/overview`), api(`/api/c/${cid}/api-key`)]);
  CTX.company = o.company; frame(cid);
  const c = o.company, r = c.rules;
  const ex = k.items[0];
  app.innerHTML = `<div class="ph"><div><h1>Settings</h1><p>For all of ${esc(c.name)}'s customers. Change one customer from their page.</p></div></div>
  <div class="card"><h2>Targets and card fees</h2><div class="fg">
  <div><label>Profit target (% of revenue kept after the cost to serve)</label><input id="s_t" type="number" value="${c.target_margin}"></div><div><label>Notice before a price goes up (days, 30 or more)</label><input id="s_n" type="number" value="${c.notice_days}"></div>
  <div><label>Card fees: percent of each charge</label><input id="s_fp" type="number" step="0.1" value="${c.fee_pct}"></div><div><label>Card fees: fixed per charge (cents)</label><input id="s_ff" type="number" step="1" value="${c.fee_fixed_cents}"></div>
  <div><label>Most card fees may take of a charge (%)</label><input id="s_ms" type="number" step="0.5" value="${c.max_fee_share}"></div><div><label>Smallest saving worth suggesting ($)</label><input id="s_min" type="number" step="0.5" value="${c.min_saving_cents / 100}"></div>
  <div><label>Suggestions to customers</label><select id="s_sm"><option value="ask" ${c.suggest_mode === "ask" ? "selected" : ""}>Wait for a person</option><option value="save" ${c.suggest_mode === "save" ? "selected" : ""}>Send money-saving ones automatically</option><option value="all" ${c.suggest_mode === "all" ? "selected" : ""}>Send all automatically</option></select></div></div>
  <h3>Test clock</h3>
  <label class="sw" style="margin:0;font-weight:400"><span><b>Play simulated usage when the clock moves</b><small>For demos. Turn it off when a real app sends usage through the API; the clock then only moves time, so renewals and invoices happen.</small></span><input type="checkbox" id="s_sim" ${c.simulate ? "checked" : ""} style="width:auto"></label>
  <p class="note">The clock exists because this runs on Stripe's test mode, where time can be moved forward to see a month of billing in seconds. Live billing has no clock: time is real time.</p>
  <h3>Rules</h3>
  ${[["warnings", "Usage warnings at 75%, 90% and 100%", "Stripe alerts, emailed by UnitIQ"], ["bestPlan", "Best-plan check", "Before a period closes, credit back what overage cost above a cheaper plan"], ["graceCredit", "Grace credit on a failed card", "Work keeps running while the customer updates the card"], ["keepCheapest", "Let customers keep themselves on the cheapest plan", "They switch it on; the move happens at renewal with an email first"]].map(([key, t, s]) => `<label class="sw" style="margin:0;font-weight:400"><span><b>${t}</b><small>${s}</small></span><input type="checkbox" id="r_${key}" ${r[key] ? "checked" : ""} style="width:auto"></label>`).join("")}
  <div class="row" style="margin-top:12px"><button class="btn p" data-a="saveset" data-c="${cid}">Save settings</button></div></div>
  <div class="card"><h2>Send usage from your own app</h2><p class="mu">Your app tells UnitIQ what each piece of work used. UnitIQ costs it, tells Stripe, and answers with the cost.</p>
  <p>${k.key ? `Current key starts <code>${esc(k.key.prefix)}</code>, made ${when(k.key.created_at)}.` : "No key yet."} <button class="btn s" data-a="newkey" data-c="${cid}">${k.key ? "Replace the key" : "Create a key"}</button></p><div id="keybox"></div>
  ${ex ? `<h3>Example (PowerShell)</h3><pre>Invoke-RestMethod -Method Post -Uri ${esc(location.origin)}/api/v1/usage \`
 -Headers @{ Authorization = "Bearer YOUR_KEY" } -ContentType "application/json" \`
 -Body '{"customer":"${esc((k.customer || {}).email || "customer@example.com")}","item":"${esc(ex.key)}","quantity":1,"resources":{${ex.resources.map((x) => `"${esc(x)}":1`).join(",")}}}'</pre>
  <p class="note">Items: ${k.items.map((i) => `<code>${esc(i.key)}</code> (${esc(i.unit)})`).join(", ")}. Resources are what the work used, such as <code>text_in_tokens</code>, <code>stt_minutes</code>, <code>image_out_tokens</code>, <code>tts_chars</code>, <code>lipsync_seconds</code> or <code>review_minutes</code>. Send <code>"success": false</code> for a failed attempt: it is costed but not billed.</p>` : ""}</div>`;
  const w = await api(`/api/c/${cid}/messages`);
  app.insertAdjacentHTML("beforeend", `<div class="card"><h2>Send events to your own tools</h2>
  <p class="mu">UnitIQ posts every message and notice as JSON to an address you choose: Slack through a workflow, Zapier, your CRM or your own server. Each post is signed with the secret below in a <code>UnitIQ-Signature</code> header, like Stripe's.</p>
  <div class="fg"><div style="grid-column:1/-1"><label>Webhook address</label><input id="wh_url" value="${esc(w.webhook.url)}" placeholder="https://hooks.zapier.com/..."></div></div>
  <div class="row" style="margin-top:10px"><button class="btn p" data-a="whsave" data-c="${cid}">Save address</button><button class="btn" data-a="whtest" data-c="${cid}" data-test="1">Use the built-in test receiver</button><button class="btn" data-a="whping" data-c="${cid}">Send a test event</button></div>
  ${w.webhook.secret ? `<p class="note">Signing secret: <code>${esc(w.webhook.secret)}</code></p>` : ""}
  <h3>Or read them with your API key</h3><pre>Invoke-RestMethod -Uri ${esc(location.origin)}/api/v1/events?after=0 \`
 -Headers @{ Authorization = "Bearer YOUR_KEY" }</pre><p class="note">Also <code>/api/v1/messages</code> for every email sent to your customers. Event types: <code>message.sent</code>, <code>notice.question</code>, <code>notice.losing_money</code>, <code>notice.payment_failed</code>, <code>notice.credit</code>, <code>notice.plan_change</code>, <code>notice.plan_choice</code>, <code>notice.usage_limit</code>, <code>notice.question_credited</code>, <code>notice.fee</code>. See them all on the <a href="#/c/${cid}/messages">Messages</a> page.</p></div>`);
}

// ---------- a customer's billing page ----------
// ---------- the customer's own billing page: Usage, and Plans and pricing ----------
// Each customer has a language. The page shows it; one tap shows the same page in English.
function viewLang(d) { let v = null; try { v = sessionStorage.getItem(`uiq_view_${d.id}`); } catch { /* fine */ } return v === "en" || !I18N.has(d.lang) ? "en" : d.lang; }
let CUST_F = null;
async function me(id, tab) {
  const d = await api(`/api/me/${id}`);
  const staff = ME.user.role !== "customer";
  const f = I18N.fmt(viewLang(d)), t = f.t;
  CUST_F = staff ? null : f;
  if (staff) { const o = await api(`/api/c/${d.company_id}/overview`); CTX.company = o.company; frame(d.company_id); } else { CTX.company = null; frame(null, d.companyName); }
  const base = `#/me/${d.id}`, pricing = tab === "pricing", home = tab === "home";
  const units = (u) => esc(f.units(u)), unit = (u) => esc(f.unit(u)), item = (n) => esc(f.item(n));
  const langSw = d.lang && d.lang !== "en" && I18N.has(d.lang) ? `<span class="row lang">${["en", d.lang].map((l) => `<button class="btn s ${f.lang === l ? "p" : ""}" data-a="vlang" data-id="${d.id}" data-v="${l}">${esc(I18N.NAMES[l])}</button>`).join("")}</span>` : "";
  // the banners
  const warnedBy = {}; for (const i of d.plan.items) { const r = i.included ? (d.qty[i.item_id] || 0) / i.included : 0; if (r >= 0.75) warnedBy[i.unit] = r >= 1 ? 100 : r >= 0.9 ? 90 : 75; }
  const byPct = {}; for (const [u, p] of Object.entries(warnedBy)) (byPct[p] = byPct[p] || []).push(f.units(u));
  const warned = Object.keys(byPct).sort((a, b) => b - a).map((p) => (Number(p) >= 100 ? t.usedAll(byPct[p].join(", ")) : t.usedPct(p, byPct[p].join(", "))));
  let paid = null; try { paid = JSON.parse(sessionStorage.getItem(`uiq_paid_${d.id}`) || "null"); sessionStorage.removeItem(`uiq_paid_${d.id}`); } catch { paid = null; }
  let upg = null; try { upg = JSON.parse(sessionStorage.getItem(`uiq_up_${d.id}`) || "null"); sessionStorage.removeItem(`uiq_up_${d.id}`); } catch { upg = null; }
  const bal = d.balance || { credit: 0, paid: 0 }, mi = d.plan.items.find((i) => i.included > 0);
  const balCard = `<div class="card bal"><h2>${esc(t.balTitle)}</h2><div class="bals">
    <div><span>${esc(t.balLeft)}</span><b class="num">${mi ? esc(f.num(Math.max(0, mi.included - (d.qty[mi.item_id] || 0)))) : "–"}</b><small>${mi ? esc(f.units(mi.unit)) : ""}</small></div>
    <div><span>${esc(t.balCredit)}</span><b class="num">${f.money(bal.credit)}</b></div>
    <div><span>${esc(t.balPaid)}</span><b class="num">${f.money(bal.paid)}</b></div></div></div>`;
  const banners = `${upg ? `<div class="ban gr"><b>${esc(t.upPaid(f.money(upg.paid || upg.total || 0)))}</b>${upg.url ? ` <a href="${esc(upg.url)}" target="_blank" rel="noopener">${esc(t.receipt)}</a>` : ""}</div>` : ""}${paid ? `<div class="ban gr"><b>${esc(t.paidBanner(f.money(paid.credit), f.money(paid.paid)))}</b></div>` : ""}
  ${d.status === "past_due" ? `<div class="ban rd"><b>${esc(t.payFailed)}</b> ${esc(t.payFailed2)}</div>` : ""}
  ${warned.length ? `<div class="ban"><b>${esc(warned.join(" "))}</b> ${esc(t.noStop)}${pricing ? "" : ` <a href="${base}/pricing">${esc(t.seePlans)}</a>`}</div>` : ""}
  ${d.pending ? `<div class="ban">${esc(d.pending.plan_id === d.plan.id ? t.pendSame(f.date(d.pending.at), d.plan.name) : t.pendMove(f.date(d.pending.at), d.pending.planName))}</div>` : ""}`;
  const head = `${staff ? `<p class="mu">This is what ${esc(d.name)} sees. <a href="#/c/${d.company_id}/cust/${d.id}">Back to the finance view</a></p>${langSw ? `<div class="strip">${langSw}</div>` : ""}` : `<div class="split strip"><a href="#/phone">‹ ${esc(t.allCustomers)}</a>${langSw}</div>`}
  ${home && !staff ? "" : `<div class="ph"><div><h1>${staff ? esc(d.name) : esc(t.yourBilling)}</h1><p>${esc(t.period(d.companyName, d.plan.name, f.date(d.periodStart), f.date(d.periodEnd)))}</p></div></div>`}
  <div class="tabs"><a href="${base}" class="${home ? "on" : ""}">${esc(t.tabHome)}</a><a href="${base}/usage" class="${tab === "usage" ? "on" : ""}">${esc(t.tabUsage)}</a><a href="${base}/pricing" class="${pricing ? "on" : ""}">${esc(t.tabPricing)}</a></div>${home ? "" : banners}`;
  let body;
  if (home) {
    // the customer's landing screen inside the company's own app: a greeting, what's new, and the way in to usage and plans
    const first = String(d.name || "").split(" ")[0];
    const mainItem = d.plan.items[0];
    const used = mainItem ? d.qty[mainItem.item_id] || 0 : 0, w = mainItem && mainItem.included ? Math.min(100, (used / mainItem.included) * 100) : 0;
    const sugPlan = d.suggest && d.plans.find((p) => p.id === d.suggest && p.id !== d.plan.id);
    const latest = (d.inbox || []).slice(0, 3).map((m) => { const x = I18N.mail(f.lang, m, f); let k = ""; try { k = JSON.parse(m.meta || "{}").k || ""; } catch { k = ""; } return `<a class="hn" href="${base}/${/suggest|warn|move|prices|upgraded|pack/.test(k) ? "pricing" : "usage"}"><b>${esc(x.subject)}</b><small>${m.sim_at ? f.date(m.sim_at) : ""}</small></a>`; }).join("");
    const sugMail = (d.inbox || []).find((m) => { try { return JSON.parse(m.meta || "{}").k === "suggest" && (m.sim_at || 0) >= d.periodStart; } catch { return false; } });
    const sx = sugMail && I18N.mail(f.lang, sugMail, f);
    const callout = sx && sugPlan ? `<a class="card callout" href="${base}/pricing"><span class="bd gr">${esc(t.newForYou)}</span><b>${esc(sx.subject)}</b><span>${esc(sx.body)}</span><span class="btn p">${esc(t.seePlans)}</span></a>` : "";
    body = `<div class="hero"><div class="hl">${esc(String(d.companyName || "?").slice(0, 1))}</div><div><h2>${esc(t.hi(first))}</h2><p>${esc(t.homeSub(d.companyName))}</p></div></div>
    ${banners}${callout}${WORK.card(d, f)}${balCard}
    <div class="card"><h2>🔔 ${esc(t.latest)}</h2>${latest || `<p class="empty">${esc(t.nothing)}</p>`}</div>
    <div class="tiles"><a class="tile" href="${base}/usage"><span class="tt">${esc(t.usageTile)}</span>
      ${mainItem ? `<b>${esc(f.item(mainItem.name))}</b><span class="num">${esc(mainItem.included ? t.ofInc(f.num(used, 1), f.num(mainItem.included)) : t.used(f.num(used, 1)))}</span>${mainItem.included ? `<div class="bar"><i style="width:${w}%"></i></div>` : ""}` : ""}
      <small>${esc(t.forYou(f.money(d.projBill)))}</small><span class="go">${esc(t.open)} ›</span></a>
    <a class="tile" href="${base}/pricing"><span class="tt">${esc(t.plansTile)}</span><b>${esc(t.curLine(d.plan.name))}</b>${sugPlan ? `<span class="bd gr">${esc(t.sugLine(sugPlan.name))}</span>` : ""}<small>${esc(t.plansTileSub)}</small><span class="go">${esc(t.open)} ›</span></a></div>`;
  } else if (pricing) {
    // every plan up front: the customer's own highlighted, the one that suits them marked
    const cur = d.plans.find((p) => p.id === d.plan.id) || { billAtPace: d.projBill };
    let sug = d.suggest && d.plans.find((p) => p.id === d.suggest && p.id !== d.plan.id);
    if (!sug) { const best = d.plans.filter((p) => p.open && p.id !== d.plan.id).sort((a, b) => a.billAtPace - b.billAtPace)[0]; if (best && best.billAtPace <= cur.billAtPace - 100) sug = best; }
    body = `<div class="card"><h2>${esc(t.plans)}</h2><p class="note">${esc(t.plansSub)}</p>${d.plans.map((p) => { const mine = p.id === d.plan.id, isSug = sug && sug.id === p.id;
      return `<div class="pcard ${mine ? "cur" : ""} ${isSug ? "sug" : ""}"><div class="split"><b class="pn">${esc(p.name)}</b><span>${mine ? `<span class="bd pu">${esc(t.yourPlan)}</span>` : ""}${isSug ? `<span class="bd gr">${esc(t.suggested)}</span>` : ""}</span></div>
      <div class="big">${p.base_cents ? esc(t.aMonth(f.money(p.base_cents))) : esc(t.payg)}</div>
      <ul class="pi">${p.items.map((i) => `<li>${i.included ? esc(t.incThen(f.num(i.included), f.units(i.unit), f.cents(i.unit_cents), f.unit(i.unit))) : esc(t.per(f.cents(i.unit_cents), f.unit(i.unit)))}</li>`).join("")}</ul>
      <p><b>${esc(t.forYou(f.money(p.billAtPace)))}</b>${isSug ? `<br><small class="gn">${esc(p.billAtPace < cur.billAtPace ? t.saves(f.money(cur.billAtPace - p.billAtPace)) : t.fitsBetter)}</small>` : ""}</p>
      ${mine || !p.open ? "" : p.base_cents > d.plan.base_cents ? `<button class="btn p" data-a="upgrade" data-id="${d.id}" data-plan="${p.id}">${esc(t.upgradeNow)}</button>` : `<button class="btn ${isSug ? "p" : ""}" data-a="switch" data-id="${d.id}" data-plan="${p.id}">${esc(t.switchRenewal)}</button>`}</div>`; }).join("")}</div>
    ${(d.packs || []).length ? `<div class="card"><h2>${esc(t.packs)}</h2><p class="note">${esc(t.packsSub)}</p>${d.packs.map((k) => `<div class="sw"><span>${esc(t.packLine(f.money(k.paid), f.money(k.credit), k.bonus))}</span><button class="btn s p" data-a="pack" data-id="${d.id}" data-i="${k.i}">${esc(t.buy(f.money(k.paid)))}</button></div>`).join("")}</div>` : ""}`;
  } else {
    const pv = d.preview || {};
    const lineText = (s) => { let x = String(s || ""); for (const i of d.plan.items) x = x.split(i.name).join(f.item(i.name)); return x; };
    const qr = (q) => { const st = q.status === "open" ? badge(t.waiting, "am") : q.status === "credited" ? badge(t.credited(f.money(q.credit_cents)), "gr") : badge(t.explained, ""); return `<div class="msg">"${esc(lineText(q.line))}" (${f.money(q.amount_cents)}) ${st}<br>${esc(q.text)}${q.reply ? `<br><span class="mu">${esc(t.answer)}: ${esc(q.reply)}</span>` : ""}<small>${esc(t.asked(f.date(q.asked_at)))}${q.answered_at ? ` · ${esc(t.answered(f.date(q.answered_at)))}` : ""}</small></div>`; };
    const sw2 = (title, sub, k, on) => `<div class="sw"><span>${esc(title)}<small>${esc(sub)}</small></span><button class="btn s ${on ? "p" : ""}" data-a="pref" data-k="${k}" data-v="${on ? 0 : 1}" data-id="${d.id}" aria-pressed="${on ? "true" : "false"}">${esc(on ? t.on : t.off)}</button></div>`;
    body = `${balCard}<div class="card"><h2>${esc(t.thisPeriod)}</h2>${d.plan.items.map((i) => { const used = d.qty[i.item_id] || 0, w = i.included ? Math.min(100, (used / i.included) * 100) : 0;
      return `<div style="margin-bottom:12px"><div class="split"><b>${item(i.name)}</b><span class="num">${esc(i.included ? t.ofInc(f.num(used, 1), f.num(i.included)) : t.used(f.num(used, 1)))}</span></div>${i.included ? `<div class="bar"><i style="width:${w}%"></i></div>` : ""}
      <span class="note">${esc(i.included && used > i.included ? t.over(f.num(used - i.included, 1), f.cents(i.unit_cents)) + " " : "")}${esc(t.pace(f.num(d.projQty[i.item_id] || 0), f.date(d.periodEnd)))} ${esc(i.included && used <= i.included ? t.after(f.num(i.included), f.cents(i.unit_cents), f.unit(i.unit)) : i.included ? "" : t.per(f.cents(i.unit_cents), f.unit(i.unit)) + ".")}</span></div>`; }).join("")}
      <div class="row">${d.items.map((i) => `<button class="btn s" data-a="use" data-id="${d.id}" data-item="${i.id}" data-n="${/minute/.test(i.unit) ? 1 : 10}">${esc(t.tryN(/minute/.test(i.unit) ? 1 : 10, /minute/.test(i.unit) ? f.unit(i.unit) : f.units(i.unit)))}</button>`).join("")}</div>
      <p class="note" style="margin-top:8px">${esc(t.tryNote)}</p></div>
    <div class="card"><h2>${esc(t.nextInv)}</h2>${pv.error ? `<p class="ng">${esc(pv.error)}</p>` : (pv.lines || []).map((l) => { const asked = (d.questions || []).find((q) => q.period === d.periodStart && (q.line === l.text || (q.price_id && q.price_id === l.price_id)));
      return `<div class="ln"><span>${esc(lineText(l.text))}${l.usage && l.amount > 0 ? `<br>${asked ? `<small class="mu">${esc(asked.status === "open" ? t.qWait : asked.status === "credited" ? t.qCred(f.money(asked.credit_cents)) : t.qExpl)}</small>` : `<button class="lk" data-a="ask" data-id="${d.id}" data-line="${esc(l.text)}" data-amt="${l.amount}" data-pid="${esc(l.price_id || "")}">${esc(t.qLine)}</button>`}` : ""}</span><span class="num">${f.money(l.amount)}</span></div>`; }).join("")
      + (pv.discount ? `<div class="ln"><span>${esc(t.discount)}</span><span class="num">${f.money(-pv.discount)}</span></div>` : "") + (pv.credits ? `<div class="ln"><span>${esc(t.credits)}</span><span class="num">${f.money(-pv.credits)}</span></div>` : "")
      + `<div class="ln tot"><span>${esc(t.estTotal)}</span><span class="num">${f.money(pv.total || 0)}</span></div><p class="note">${esc(t.qNote(f.date(d.periodEnd)))}</p>`}</div>
    ${(d.questions || []).length ? `<div class="card"><h2>${esc(t.yourQs)}</h2>${d.questions.map(qr).join("")}</div>` : ""}
    <div class="card"><h2>${esc(t.settings)}</h2>
    ${d.hasEconomy ? sw2(t.economy, t.economyNote, "economy", d.economy) : ""}${sw2(t.tell, t.tellNote, "tell", d.pref.tell)}${sw2(t.auto, t.autoNote, "auto", d.pref.auto)}
    <div class="sw"><span>${esc(t.cap)}<small>${esc(d.cap_cents ? t.capOn(f.money(d.cap_cents)) : t.capOff)}</small></span><button class="btn s" data-a="cap" data-id="${d.id}" data-v="${d.cap_cents || ""}">${esc(d.cap_cents ? t.change : t.setCap)}</button></div>
    <div class="sw"><span>${esc(t.card)}<small>${esc(t.cardNote)}</small></span><button class="btn s" data-a="portal" data-id="${d.id}">${esc(t.manage)}</button></div></div>
    <div class="card"><h2>${esc(t.inbox)}</h2>${d.inbox && d.inbox.length ? d.inbox.map((m) => { const x = I18N.mail(f.lang, m, f); return `<div class="msg"><b>${esc(x.subject)}</b><br>${esc(x.body)}<small>${m.sim_at ? f.date(m.sim_at) : esc(when(m.at))}</small></div>`; }).join("") : `<p class="empty">${esc(t.nothing)}</p>`}</div>`;
  }
  app.innerHTML = `<div class="cust" dir="${f.rtl ? "rtl" : "ltr"}" lang="${f.lang}">${head}${body}</div>`;
}
// back from Stripe Checkout after buying credit
async function paidPage() {
  bare();
  app.innerHTML = `<div class="card"><h1>…</h1></div>`;
  const s = new URLSearchParams(location.search).get("session");
  const r = await api(`/api/public/paid?session=${encodeURIComponent(s)}`);
  try { sessionStorage.setItem(`uiq_paid_${r.customer_id}`, JSON.stringify({ credit: r.credit, paid: r.paid })); } catch { /* the banner is optional */ }
  history.replaceState(null, "", `/#/me/${r.customer_id}/pricing`);
  ME = await api("/api/me");
  render();
}
const sw = (t, s, k, on, id) => `<div class="sw"><span>${esc(t)}<small>${esc(s)}</small></span><button class="btn s ${on ? "p" : ""}" data-a="pref" data-k="${k}" data-v="${on ? 0 : 1}" data-id="${id}" aria-pressed="${on ? "true" : "false"}">${on ? "On" : "Off"}</button></div>`;
const mails = (list) => (list && list.length ? list.map((m) => `<div class="msg"><b>${esc(m.subject)}</b><br>${esc(m.body)}<small>${simWhen(m)}</small></div>`).join("") : '<p class="empty">Nothing yet.</p>');

// ---------- public sign-up ----------
async function join(slug) {
  setTimeout(scenPanel, 0);
  bare();
  const c = await api(`/api/public/company/${encodeURIComponent(slug)}`);
  app.innerHTML = `<div class="ph"><div><h1>${esc(c.name)}</h1><p>${esc(c.sells)}. Live usage, a warning before you run out, and nothing stops mid-month.</p></div>${ME.user ? "" : '<a class="btn" href="/#/">Log in</a>'}</div>
  <div class="plans">${c.plans.map((p) => `<label class="card plan" style="cursor:pointer;margin:0"><input type="radio" name="plan" value="${p.id}" style="width:auto"> <b>${esc(p.name)}</b><br>${p.base_cents ? `<b class="big">${money(p.base_cents)}</b> <span class="mu">a month</span>` : `<b class="big">$0</b> <span class="mu">a month, pay for what you use</span>`}
  ${p.items.map((i) => `<p style="margin:6px 0 0">${i.included ? `${nf(i.included)} ${esc(pl(i.unit))} included, then ` : ""}${cents(i.unit_cents)} per ${esc(i.unit)}</p>`).join("")}</label>`).join("")}</div>
  <form class="card" id="jf" style="margin-top:14px"><h2>Your account</h2><div class="fg"><div><label>Name</label><input id="j_n" required></div><div><label>Email</label><input id="j_e" type="email" required></div>
  <div><label>Country (2 letters)</label><input id="j_c" maxlength="2" placeholder="US"></div><div><label>Choose a password</label><input id="j_p" type="password" minlength="8" required></div></div>
  <button class="btn p" style="margin-top:12px">Continue to payment</button><p class="note" style="margin-top:8px">Test card 4242 4242 4242 4242. No real money.</p></form>`;
  const first = document.querySelector('input[name="plan"]'); if (first) first.checked = true;
  document.getElementById("jf").onsubmit = async (e) => {
    e.preventDefault();
    const plan = (document.querySelector('input[name="plan"]:checked') || {}).value;
    try { const r = await api(`/api/public/signup/${encodeURIComponent(slug)}`, { plan_id: plan, name: val("j_n"), email: val("j_e"), country: (val("j_c") || "").toUpperCase(), password: val("j_p") }); location.href = r.url; }
    catch (err) { toast(err.message); }
  };
}
async function welcome() {
  bare();
  app.innerHTML = `<div class="card"><h1>Finishing your sign-up…</h1></div>`;
  const s = new URLSearchParams(location.search).get("session");
  const r = await api(`/api/public/finish?session=${encodeURIComponent(s)}`);
  ME = await api("/api/me");
  history.replaceState(null, "", `/#/me/${r.customer_id}`);
  render();
}

// ---------- buttons ----------
// ---------- the bell: unread messages, and a pop-up when a new one arrives ----------
const BELL = { n: null, key: null, items: [] };
// a customer's messages are shown in their language
const bellItem = (m) => {
  if (!m.subject) return m;
  let k = ""; try { k = JSON.parse(m.meta || "{}").k || ""; } catch { k = ""; }
  const link = ME.user && ME.user.customer_id ? `#/me/${ME.user.customer_id}/${/suggest|warn|move|prices|upgraded|pack/.test(k) ? "pricing" : "usage"}` : null;
  if (!CUST_F) return { ...m, link };
  const x = I18N.mail(CUST_F.lang, m, CUST_F); return { ...m, title: x.subject, body: x.body, link };
};
async function refreshBell(cid) {
  try {
    const key = `${ME.user.id}:${cid || "me"}`;
    const b = await api(`/api/bell${cid ? `?cid=${cid}` : ""}`);
    b.items = b.items.map(bellItem);
    const el = document.getElementById("bellN"); if (!el) return false;
    el.hidden = !b.unread; el.textContent = b.unread > 9 ? "9+" : String(b.unread);
    const t = CUST_F ? CUST_F.t : null, topId = b.items[0] && b.items[0].id;
    let fresh = false;
    if (BELL.key !== key) { if (b.unread) setTimeout(() => toast(t ? t.newMsgs(b.unread, b.items[0].title) : `${b.unread} new message${b.unread > 1 ? "s" : ""}: ${b.items[0].title}`, 5000), 900); }
    else if (topId && topId !== BELL.top && b.unread >= BELL.n) { fresh = true; toast(t ? t.newOne(b.items[0].title) : `New: ${b.items[0].title}`, 6000); }
    Object.assign(BELL, { n: b.unread, key, items: b.items, cid, top: topId });
    return fresh;
  } catch (e) { return false; /* the bell never breaks a page */ }
}
// Every few seconds: anything new from the other side (a customer on a phone, or the finance team on
// a laptop) pops up, and the page that shows it redraws itself.
async function livePoll() {
  if (!ME.user || document.hidden || !document.getElementById("bellN")) return;
  const h = location.hash || "#/", m = h.match(/^#\/c\/(\d+)(\/cust\/\d+|\/messages|\/safety)?\/?$/), mine = /^#\/me\/\d+/.test(h) && ME.user.role === "customer";
  if (!m && !mine) return;
  const fresh = await refreshBell(m ? m[1] : null);
  const busy = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.nodeName), open = document.getElementById("bellP") && !document.getElementById("bellP").hidden;
  if (fresh && !busy && !open) { const y = window.scrollY; await render(); window.scrollTo(0, y); }
}
setInterval(livePoll, 4000);
function qRow(q, cid, staff) {
  const st = q.status === "open" ? badge("Waiting", "am") : q.status === "credited" ? badge(`Credited ${money(q.credit_cents)}`, "gr") : badge("Explained", "");
  return `<div class="msg">${staff && q.customer ? `<b>${esc(q.customer)}:</b> ` : ""}"${esc(q.line)}" (${money(q.amount_cents)}) ${st}<br>${esc(q.text)}${q.reply ? `<br><span class="mu">Answer: ${esc(q.reply)}</span>` : ""}<small>Asked ${day(q.asked_at)}${q.answered_at ? ` · answered ${day(q.answered_at)}` : ""}</small>${staff && q.status === "open" ? `<span class="row"><button class="btn s p" data-a="qcredit" data-c="${cid}" data-q="${q.id}" data-amt="${q.amount_cents}">Credit it</button><button class="btn s" data-a="qexplain" data-c="${cid}" data-q="${q.id}">Explain</button></span>` : ""}</div>`;
}
const ACT = {
  async scen(b) {
    const s = SCEN.list[Number(b.i)];
    try { sessionStorage.setItem("mg_scen", JSON.stringify(s)); } catch { /* the steps panel is optional */ }
    if (!s.email) { location.href = s.go; return false; }
    try { await api("/api/login", { email: s.email, password: SCEN.pw }); }
    catch (e) { toast(`Could not log in as ${s.email} with ${SCEN.pw}. Were other passwords chosen in set-up?`, 6000); return false; }
    ME = await api("/api/me"); location.hash = s.go; await render(); window.scrollTo(0, 0); return false;
  },
  async loginas(b) {
    try { if (ME.user) await api("/api/logout", {}); await api("/api/login", { email: b.email, password: QS.pw }); }
    catch (e) { toast(`Could not log in as ${b.email} with ${QS.pw}.`, 6000); return false; }
    try { sessionStorage.removeItem("mg_scen"); } catch { /* fine */ }
    ME = await api("/api/me"); location.hash = b.go; window.scrollTo(0, 0); await render(); return false;
  },
  async tryas(b) {
    try { if (ME.user) await api("/api/logout", {}); await api("/api/login", { email: b.email, password: PHONE.pw }); }
    catch (e) { toast(`Could not log in as ${b.email} with ${PHONE.pw}.`, 6000); return false; }
    ME = await api("/api/me"); location.hash = `#/me/${b.id}`; window.scrollTo(0, 0); return false;
  },
  vlang(b) { try { sessionStorage.setItem(`uiq_view_${b.id}`, b.v === "en" ? "en" : "own"); } catch { /* fine */ } render(); return false; },
  async pack(b) { const r = await api(`/api/me/${b.id}/pack`, { i: Number(b.i) }); location.href = r.url; return false; },
  scenend() { try { sessionStorage.removeItem("mg_scen"); } catch { /* fine */ } scenPanel(); return false; },
  bell() {
    const p = document.getElementById("bellP"); if (!p) return false;
    if (!p.hidden) { p.hidden = true; return false; }
    const all = BELL.cid ? `#/c/${BELL.cid}/messages` : `#/me/${ME.user.customer_id}`;
    const bt = CUST_F ? CUST_F.t : { messages: "Messages", markRead: "Mark all read", seeAll: "See all", noMessages: "No messages yet." };
    p.innerHTML = `<div class="split"><b>${esc(bt.messages)}</b><span class="row"><button class="lk" data-a="bellread">${esc(bt.markRead)}</button><a class="sm" href="${all}">${esc(bt.seeAll)}</a></span></div>${BELL.items.length ? BELL.items.map((m) => `<div class="bi ${m.read_at ? "" : "un"}">${m.link ? `<a href="${esc(m.link)}"><b>${esc(m.title)}</b></a>` : `<b>${esc(m.title)}</b>`}<br><span class="sm">${esc(String(m.body || "").slice(0, 320))}</span><small>${m.sim_at ? (CUST_F ? CUST_F.date(m.sim_at) : day(m.sim_at)) : ""}</small></div>`).join("") : `<p class="empty">${esc(bt.noMessages)}</p>`}`;
    p.hidden = false; return false;
  },
  async bellread() { await api("/api/bell/read", { cid: BELL.cid }); document.getElementById("bellP").hidden = true; await refreshBell(BELL.cid); return false; },
  async msgf(b) { await coMessages(b.c, b.k || undefined); return false; },
  async whsave(b) { const r = await api(`/api/c/${b.c}/webhook`, { url: val("wh_url") }); toast(r.url ? "Saved. Events now go to that address." : "Address removed. Events are still stored for the API."); },
  async whtest(b) { await api(`/api/c/${b.c}/webhook`, { useTestReceiver: true }); toast("Events now go to UnitIQ's test receiver. See them on Messages."); },
  async whping(b) { const r = await api(`/api/c/${b.c}/webhook/test`, {}); toast(r.status || "Sent."); },
  async ask(b) {
    const t = (CUST_F || I18N.fmt("en")).t;
    const text = prompt(t.qPrompt(b.line), t.qDefault);
    if (!text) return false;
    await api(`/api/me/${b.id}/question`, { line: b.line, amount_cents: Number(b.amt), price_id: b.pid || null, text });
    toast(t.qSent);
  },
  async qcredit(b) {
    const v = prompt("Credit how much? (dollars, up to the line amount)", (Number(b.amt) / 100).toFixed(2));
    if (v === null) return false;
    const reply = prompt("A note for the customer (optional)", "Sorry about that. We have taken it off.") || "";
    await api(`/api/c/${b.c}/question/${b.q}`, { action: "credit", cents: Math.round(Number(v) * 100), reply });
    toast("Credited in Stripe. The customer is told.");
  },
  async qexplain(b) {
    const reply = prompt("Explain the charge to the customer", "These were long jobs: each one used more of the service than usual.");
    if (!reply) return false;
    await api(`/api/c/${b.c}/question/${b.q}`, { action: "explain", reply });
    toast("Explanation sent.");
  },
  async lib(b) {
    const pw = prompt("Password for this company's finance and customer logins (8 or more characters). Leave empty for no logins.", "Password@123");
    if (pw === null) return false;
    toast("Creating the company, its meters and prices in Stripe, then playing 30 days...", 60000);
    const r = await api(`/api/admin/library/${b.slug}`, { password: pw, days: 30 });
    ME = await api("/api/me"); toast(r.finance ? `Ready. Finance login: ${r.finance}` : "Ready."); go(`#/c/${r.id}`);
    return false;
  },
  async logout() { try { sessionStorage.removeItem("mg_scen"); } catch { /* fine */ } await api("/api/logout", {}); ME = await api("/api/me"); location.hash = "#/"; },
  async run(b) { toast(`Running ${b.n} day${b.n > 1 ? "s" : ""}. ${ME.mode === "mock" ? "" : "Stripe moves its test clocks, which takes a little while."}`, 60000); const r = await api(`/api/c/${b.c}/run`, { days: Number(b.n) }); toast(`Done. Test clock now ${day(r.now)}.`); },
  addcust() { addCustomerForm(location.hash.split("/")[2]); return false; },
  closeadd() { document.getElementById("addbox").innerHTML = ""; return false; },
  async credit(b) { const v = prompt("Credit amount in dollars", "10"); if (!v) return false; const r = prompt("Reason the customer will see", "Goodwill credit") || ""; await api(`/api/c/${cidNow()}/credit`, { customer_id: b.id, cents: Math.round(Number(v) * 100), reason: r }); toast("Credit added in Stripe."); },
  async suggest(b) { await api(`/api/c/${cidNow()}/suggest`, { customer_id: b.id }); toast("Suggestion emailed."); },
  async retire(b) { if (!confirm("Send notice and move this customer at a renewal, with 30% off for 12 months?")) return false; await api(`/api/c/${cidNow()}/schedule`, { customer_id: b.id, plan_id: b.plan, coupon: true }); toast("Scheduled in Stripe. Notice sent."); },
  async undo(b) { await api(`/api/c/${b.c}/undo`, { action_id: Number(b.id) }); toast("Undone in Stripe."); },
  async pause(b) { await api(`/api/c/${b.c}/pause`, { paused: b.v === "1" }); },
  async poll(b) { await api(`/api/c/${b.c}/poll`, {}); toast("Checked Stripe."); },
  async setprice(b) { if (!confirm(`Set the price to ${cents(Number(b.v))} for new sign-ups on this plan? A new price is created in Stripe.`)) return false; await api(`/api/c/${b.c}/item-price`, { plan_id: b.plan, item_id: b.item, unit_cents: Number(b.v) }); toast("New price created in Stripe for new sign-ups."); },
  async movecur(b) { if (!confirm("Move every customer on this plan who still has an older price to today's prices, at a renewal with notice?")) return false; const r = await api(`/api/c/${b.c}/move-current`, { plan_id: b.plan }); toast(r.moved ? `${r.moved} customer${r.moved === 1 ? "" : "s"} scheduled, notices sent.` : "Everyone is already on today's prices."); },
  async plantest(b) {
    const p = (CTX.plans || []).find((x) => x.id === Number(b.plan));
    const items = {}; for (const i of p.items) items[i.item_id] = { unit_cents: val(`pt_u_${p.id}_${i.item_id}`), included: val(`pt_i_${p.id}_${i.item_id}`) };
    const bc = val(`pt_b_${p.id}`);
    const r = await api(`/api/c/${b.c}/plan-test`, { plan_id: p.id, change: { base_cents: bc === "" || bc === undefined ? undefined : Math.round(Number(bc) * 100), items } });
    document.getElementById(`ptr_${p.id}`).innerHTML = `<h3>At this period's pace</h3>${r.rows.map((x) => `<div class="ln"><span>${esc(x.name)}<br><small class="mu">bill ${money(x.before)} → ${money(x.after)}</small></span><span class="num">profit ${money(x.profitBefore)} → <b class="${x.profitAfter < 0 ? "ng" : ""}">${money(x.profitAfter)}</b></span></div>`).join("") || '<p class="empty">No customers on this plan.</p>'}
    <div class="ln tot"><span>All ${r.rows.length}</span><span class="num">${money(r.totals.profitBefore)} → ${money(r.totals.profitAfter)}</span></div>`;
    return false;
  },
  async editrate(b) { const v = prompt(`${b.l}: cost in cents per ${b.u}`, b.v); if (v === null) return false; const again = confirm("Recalculate the cost of past usage with this rate too?"); await api(`/api/c/${b.c}/rate`, { rate_id: Number(b.id), cents: Number(v), recompute: again }); toast("Cost updated."); },
  async pcheck(b) {
    const r = await api(`/api/c/${b.c}/provider-check`, { rate_id: Number(val("pc_r")), invoice_dollars: val("pc_v"), days: 30 });
    document.getElementById("pc_out").innerHTML = `<div class="ban" style="margin-top:12px">Used: <b>${nf(r.used)} ${esc(r.rate.unit_label)}</b>. The cost table says <b>${money(r.ours)}</b>; the invoice says <b>${money(r.invoice)}</b>${r.diffPct !== null ? ` (${r.diffPct > 0 ? "+" : ""}${r.diffPct}%)` : ""}.
    ${r.diffPct !== null && Math.abs(r.diffPct) > 200 ? `<br><b class="ng">That is far from the cost table.</b> Check that the invoice covers only this cost line and only these 30 days before using the rate.` : ""}
    ${r.newRate !== null ? `<br>Real rate: <b>${cents(r.newRate)} per ${perUnit(r.rate)}</b>. <button class="btn s p" data-a="userate" data-c="${b.c}" data-id="${r.rate.id}" data-v="${r.newRate}">Use this rate</button>` : ""}</div>`;
    return false;
  },
  async userate(b) { await api(`/api/c/${b.c}/rate`, { rate_id: Number(b.id), cents: Number(b.v), recompute: true }); toast("Rate updated and past usage recalculated."); },
  async saveset(b) {
    const rules = {}; for (const k of ["warnings", "bestPlan", "graceCredit", "keepCheapest"]) rules[k] = document.getElementById(`r_${k}`).checked;
    await api(`/api/c/${b.c}/settings`, { simulate: document.getElementById("s_sim").checked, target_margin: val("s_t"), notice_days: val("s_n"), fee_pct: val("s_fp"), fee_fixed_cents: val("s_ff"), max_fee_share: val("s_ms"), min_saving_cents: Math.round(Number(val("s_min")) * 100), suggest_mode: val("s_sm"), rules });
    toast("Saved.");
  },
  async newkey(b) {
    if (!confirm("Create a new key? The old one stops working.")) return false;
    const r = await api(`/api/c/${b.c}/api-key`, {});
    document.getElementById("keybox").innerHTML = `<div class="ban">Copy this key now. It is shown only once.<br><code>${esc(r.key)}</code></div>`;
    return false;
  },
  async feeset() { await api("/api/admin/fee-settings", { rate: val("fr"), floor_dollars: val("ff"), cap_dollars: val("fc") }); toast("Fee saved."); },
  async billfee(b) { await api("/api/admin/fee", { company_id: Number(b.c), month: b.m }); toast("Fee invoice created and charged in Stripe."); },
  async pref(b) { await api(`/api/me/${b.id}/prefs`, { [b.k]: b.v === "1" }); },
  async cap(b) { const v = prompt(CUST_F ? CUST_F.t.capPrompt : "Monthly spending cap in dollars (leave empty for no cap)", b.v ? Number(b.v) / 100 : ""); if (v === null) return false; await api(`/api/me/${b.id}/prefs`, { cap_cents: v === "" ? 0 : Math.round(Number(v) * 100) }); },
  async upgrade(b) {
    const f = CUST_F || I18N.fmt("en"), t = f.t; if (!confirm(t.upConfirm)) return false;
    const r = await api(`/api/me/${b.id}/upgrade`, { plan_id: Number(b.plan) });
    try { sessionStorage.setItem(`uiq_up_${b.id}`, JSON.stringify(r || {})); } catch { /* the banner is optional */ }
    toast(r && (r.paid || r.total) ? t.upPaid(f.money(r.paid || r.total)) : t.upgraded);
  },
  async dsug(b) { const r = await api(`/api/c/${b.c}/suggest`, { customer_id: Number(b.id) }); toast(`Suggestion sent to ${b.name}. It shows on their phone within a few seconds.`, 6000); },
  async switch(b) { const t = (CUST_F || I18N.fmt("en")).t; await api(`/api/me/${b.id}/switch`, { plan_id: Number(b.plan) }); toast(t.switched); },
  async use(b) { const t = (CUST_F || I18N.fmt("en")).t; const r = await api(`/api/me/${b.id}/use`, { item_id: Number(b.item), count: Number(b.n) }); toast(r.sent ? t.sent(r.sent) : r.last && r.last.message ? r.last.message : "Not sent."); },
  async portal(b) { const r = await api(`/api/me/${b.id}/portal`, {}); location.href = r.url; return false; },
};
const cidNow = () => (location.hash.match(/^#\/c\/(\d+)/) || [])[1];
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-a]"); if (!el || !ACT[el.dataset.a]) return;
  e.preventDefault(); if (el.disabled) return; el.disabled = true;
  try { const again = await ACT[el.dataset.a](el.dataset); if (again !== false) await render(); }
  catch (err) { toast(err.message); }
  finally { el.disabled = false; }
});

// ---------- which screen ----------
async function render() {
  try {
    if (location.pathname.startsWith("/join/")) { if (!ME.mode) ME = await api("/api/me"); return await join(location.pathname.split("/")[2]); }
    if (location.pathname === "/welcome") return await welcome();
    if (location.pathname === "/paid") return await paidPage();
    if (!ME.mode) ME = await api("/api/me");
    const hh = location.hash || "#/";
    if (hh === "#/phone" || hh === "#/customer") return await phone();
    if (hh === "#/client") return clients();
    if (!ME.user) return login();
    const h = (location.hash || "#/").slice(1);
    let m;
    const u = ME.user;
    if ((m = h.match(/^\/me\/(\d+)(\/pricing|\/usage)?/))) return await me(m[1], m[2] ? m[2].slice(1) : "home");
    if (u.role === "customer") return go(`#/me/${u.customer_id}`);
    if ((m = h.match(/^\/c\/(\d+)\/cust\/(\d+)/))) return await coCustomer(m[1], m[2]);
    if ((m = h.match(/^\/c\/(\d+)\/pricing/))) return await coPricing(m[1]);
    if ((m = h.match(/^\/c\/(\d+)\/costs/))) return await coCosts(m[1]);
    if ((m = h.match(/^\/c\/(\d+)\/reconcile/))) return await coReconcile(m[1]);
    if ((m = h.match(/^\/c\/(\d+)\/safety/))) return await coSafety(m[1]);
    if ((m = h.match(/^\/c\/(\d+)\/messages/))) return await coMessages(m[1]);
    if ((m = h.match(/^\/c\/(\d+)\/settings/))) return await coSettings(m[1]);
    if ((m = h.match(/^\/c\/(\d+)/))) return await coHome(m[1]);
    if (u.role === "company") return go(`#/c/${u.company_id}`);
    if ((m = h.match(/^\/admin\/fees\/(\d+)/))) return await adminFees(m[1]);
    if (h === "/admin/new") return adminNew();
    if (h === "/admin/library") return await adminLibrary();
    if (h === "/admin/logins") return await adminLogins();
    return await adminHome();
  } catch (err) {
    app.innerHTML = `<div class="card"><h2>Something went wrong</h2><p>${esc(err.message)}</p><a class="btn" href="#/">Back to the start</a></div>`;
  }
}
window.addEventListener("hashchange", render);
render();
