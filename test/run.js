// End-to-end check with the pretend Stripe. Run:  node test/run.js
// It uses its own temporary database, so your real data is never touched.
const path = require("path"), os = require("os"), fs = require("fs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mg-test-"));
Object.assign(process.env, { STRIPE_MODE: "mock", MG_DB: path.join(tmp, "t.db"), MG_MOCK_FILE: path.join(tmp, "mock.json"), MG_MAIL_DIR: path.join(tmp, "mail"), PORT: "14343", HOST: "127.0.0.1", MG_ADMIN_EMAIL: "admin@test.local", MG_ADMIN_PASSWORD: "admin-pass-1", MG_DEMO_PASSWORD: "demo-pass-1" });
const { execFileSync } = require("child_process");
let fails = 0, n = 0;
const ok = (name, cond, extra) => { n++; console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== undefined ? " :: " + (typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 400) : ""}`); if (!cond) fails++; };

(async () => {
  try { execFileSync(process.execPath, [path.join(__dirname, "..", "setup.js"), "--fresh", "--yes", "--days", "40"], { env: process.env, stdio: "pipe" }); ok("set-up runs", true); }
  catch (e) { ok("set-up runs", false, String(e.stdout) + String(e.stderr)); process.exit(1); }
  const { start, server } = require("../server.js");
  start();
  await new Promise((r) => setTimeout(r, 300));
  const B = "http://127.0.0.1:14343";
  const jar = {};
  async function req(who, method, p, body, raw) {
    const h = { Accept: "application/json" };
    if (jar[who]) h.Cookie = jar[who];
    if (body !== undefined && !raw) h["Content-Type"] = "application/json";
    const r = await fetch(B + p, { method, headers: h, body: body === undefined ? undefined : raw ? body : JSON.stringify(body), redirect: "manual" });
    const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
    const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
    return { status: r.status, d, headers: r.headers };
  }
  const get = (who, p) => req(who, "GET", p), post = (who, p, b) => req(who, "POST", p, b || {});

  // logins and permissions
  ok("wrong password refused", (await post("x", "/api/login", { email: "admin@test.local", password: "nope" })).status === 400);
  ok("admin logs in", (await post("admin", "/api/login", { email: "admin@test.local", password: "admin-pass-1" })).status === 200);
  ok("finance logs in", (await post("fin", "/api/login", { email: "finance@voxa.example", password: "demo-pass-1" })).status === 200);
  ok("customer logs in", (await post("cus", "/api/login", { email: "ben@example.co.uk", password: "demo-pass-1" })).status === 200);
  ok("not logged in gets 401", (await get("nobody", "/api/c/1/overview")).status === 401);
  const ov = await get("admin", "/api/admin/overview");
  ok("admin sees 8 companies, each with its industry", ov.d.companies && ov.d.companies.length === 8 && ov.d.companies.every((c) => c.industry && c.label.includes(" · ")), ov.d.companies.map((c) => c.label));
  const ids = Object.fromEntries(ov.d.companies.map((c) => [c.slug, c.id]));
  ok("finance can't see another company", (await get("fin", `/api/c/${ids.draftloom}/overview`)).status === 403);
  ok("customer can't see company figures", (await get("cus", `/api/c/${ids.draftloom}/overview`)).status === 403);

  // company views
  const dl = (await get("admin", `/api/c/${ids.draftloom}/overview`)).d;
  const by = (o, nm) => o.customers.find((c) => c.name.startsWith(nm));
  ok("usage was costed", dl.totals.cost > 0 && dl.totals.revenue > 0, dl.totals);
  ok("Emil on Founders is losing money", by(dl, "Emil").decision.status === "Losing money", by(dl, "Emil").decision);
  ok("Fatima's card failed", by(dl, "Fatima").status === "past_due", by(dl, "Fatima").status);
  const dub = (await get("admin", `/api/c/${ids.dubline}/overview`)).d;
  ok("video company costs include lip-sync", dub.totals.cost > 10000, dub.totals);
  const maya = (await get("admin", `/api/c/${ids.dubline}/customer/${by(dub, "Maya").id}`)).d;
  ok("cost broken down by kind (video, voice, people)", ["Video lip-sync", "New voice (text to speech)", "Human QA"].every((l) => maya.costByKind.some((k) => k.label === l)), maya.costByKind.map((k) => k.label));
  ok("Stripe preview read", maya.preview && maya.preview.lines && maya.preview.lines.length >= 2, maya.preview);
  const vox = (await get("fin", `/api/c/${ids.voxa}/overview`)).d;
  ok("voice company has audio costs", vox.totals.cost > 0);
  const ret = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d;
  ok("image company: heavy seller told about Studio", by(ret, "Atelier").decision.move && by(ret, "Atelier").decision.move.planName === "Studio", by(ret, "Atelier").decision);

  // the customer's own page hides costs
  const benId = by(dl, "Ben").id;
  const benSelf = (await get("cus", `/api/me/${benId}`)).d;
  ok("customer sees their bill", benSelf.bill > 0 && benSelf.plans.length >= 2, benSelf);
  ok("customer does not see AI cost", benSelf.cost === undefined && benSelf.decision === undefined && benSelf.costByKind === undefined);
  ok("customer can't open another customer", (await get("cus", `/api/me/${by(dl, "Ana").id}`)).status === 403);

  // actions
  // credits come off usage (metered) charges, so use a customer who is over their allowance
  const mayaId = by(dub, "Maya").id;
  const before = (await get("admin", `/api/c/${ids.dubline}/customer/${mayaId}`)).d.preview.credits || 0;
  ok("add credit", (await post("admin", `/api/c/${ids.dubline}/credit`, { customer_id: mayaId, cents: 500, reason: "Goodwill" })).status === 200);
  let cd = (await get("admin", `/api/c/${ids.dubline}/customer/${mayaId}`)).d;
  ok("credit shows on Stripe's preview", cd.preview.credits === before + 500, cd.preview);
  const act = cd.actions.find((a) => a.undo && !a.undone_at && /Goodwill/.test(a.what));
  ok("undo the credit", (await post("admin", `/api/c/${ids.dubline}/undo`, { action_id: act.id })).status === 200);
  cd = (await get("admin", `/api/c/${ids.dubline}/customer/${mayaId}`)).d;
  ok("credit gone after undo", (cd.preview.credits || 0) === before, cd.preview);
  const sug = await post("admin", `/api/c/${ids.draftloom}/suggest`, { customer_id: benId });
  ok("send suggestion to Ben", sug.status === 200, sug.d);
  const emil = by(dl, "Emil");
  ok("schedule Emil's move with coupon", (await post("admin", `/api/c/${ids.draftloom}/schedule`, { customer_id: emil.id, plan_id: emil.decision.move.plan_id, coupon: true })).status === 200);
  ok("Emil shows Moving", (await get("admin", `/api/c/${ids.draftloom}/overview`)).d.customers.find((c) => c.id === emil.id).decision.status === "Moving");
  const proId = (await get("admin", `/api/c/${ids.draftloom}/plans`)).d.find((p) => p.key === "pro").id;
  ok("customer upgrades now", (await post("cus", `/api/me/${benId}/upgrade`, { plan_id: proId })).status === 200);
  ok("Ben now on Pro", (await get("cus", `/api/me/${benId}`)).d.plan.name === "Pro");
  ok("customer turns on economy mode", (await post("cus", `/api/me/${benId}/prefs`, { economy: true })).status === 200);
  ok("customer sets a cap", (await post("cus", `/api/me/${benId}/prefs`, { cap_cents: 6000 })).status === 200);
  const items = (await get("admin", `/api/c/${ids.draftloom}/api-key`)).d.items;
  const use = await post("cus", `/api/me/${benId}/use`, { item_id: (await get("cus", `/api/me/${benId}`)).d.items[0].id, count: 3 });
  ok("customer sends usage", use.status === 200 && use.d.sent >= 1, use.d);
  ok("portal link", /stripe-mock\/portal/.test((await post("cus", `/api/me/${benId}/portal`)).d.url || ""));

  // pricing tools
  const pu = (await get("admin", `/api/c/${ids.voxa}/price-unit`)).d;
  const longNote = pu.items.find((x) => x.item.key === "note_long");
  ok("Price a unit: long voice notes cost more than their price", longNote && longNote.avgCost > 0 && longNote.current.some((c) => c.margin < 60), longNote);
  ok("Price a unit recommends a higher price", longNote.rec > 10, longNote.rec);
  const vplans = (await get("admin", `/api/c/${ids.voxa}/plans`)).d;
  const payg = vplans.find((p) => p.key === "payg");
  const test = await post("admin", `/api/c/${ids.voxa}/plan-test`, { plan_id: payg.id, change: { items: { [longNote.item.id]: { unit_cents: longNote.rec } } } });
  ok("plan test shows more profit", test.d.totals.profitAfter > test.d.totals.profitBefore, test.d.totals);
  const vBefore = (await get("admin", `/api/c/${ids.voxa}/overview`)).d.customers.filter((c) => c.plan.id === payg.id);
  ok("set new price in Stripe", (await post("admin", `/api/c/${ids.voxa}/item-price`, { plan_id: payg.id, item_id: longNote.item.id, unit_cents: longNote.rec })).status === 200);
  ok("same price again is refused", (await post("admin", `/api/c/${ids.voxa}/item-price`, { plan_id: payg.id, item_id: longNote.item.id, unit_cents: longNote.rec })).status === 400);
  const vAfter = (await get("admin", `/api/c/${ids.voxa}/overview`)).d.customers.filter((c) => c.plan.id === payg.id);
  ok("current customers are still billed at their older price", vAfter.every((c) => c.plan.items.find((i) => i.item_id === longNote.item.id).unit_cents === 10) && vAfter.every((c) => vBefore.find((b) => b.id === c.id).bill === c.bill), vAfter.map((c) => c.plan.items));
  const olderCount = (await get("admin", `/api/c/${ids.voxa}/plans`)).d.find((p) => p.id === payg.id).older;
  ok("plans page counts customers on older prices", olderCount === vAfter.length, { olderCount, n: vAfter.length });
  const mv = await post("admin", `/api/c/${ids.voxa}/move-current`, { plan_id: payg.id });
  ok("move current customers at renewal", mv.status === 200 && mv.d.moved === olderCount, mv.d);
  ok("nobody left to move", (await post("admin", `/api/c/${ids.voxa}/move-current`, { plan_id: payg.id })).d.moved === 0);
  const meeraMail = (await get("admin", `/api/c/${ids.voxa}/customer/${vAfter[0].id}`)).d.inbox[0];
  ok("the customer is told their prices change, not their plan", /prices change/.test(meeraMail.subject) && /long notes 10¢ to/.test(meeraMail.body), meeraMail);

  // costs: provider invoice check
  const rates = (await get("admin", `/api/c/${ids.dubline}/rates`)).d.rates;
  const lip = rates.find((r) => r.kind === "lipsync_seconds");
  const pc = await post("admin", `/api/c/${ids.dubline}/provider-check`, { rate_id: lip.id, invoice_dollars: 100, days: 30 });
  ok("provider check works out a real rate", pc.status === 200 && pc.d.newRate > 0, pc.d);
  ok("use the real rate and recalculate", (await post("admin", `/api/c/${ids.dubline}/rate`, { rate_id: lip.id, cents: pc.d.newRate, recompute: true })).d.recalculated > 0);

  // run more days: the scheduled moves happen and invoices reconcile
  const emilNow = (await get("admin", `/api/c/${ids.draftloom}/overview`)).d;
  const pend = by(emilNow, "Emil").pending;
  ok("price rise waits for 30 days' notice", pend && pend.at - emilNow.now >= 30 * 86400, { pend, now: emilNow.now });
  const days = Math.ceil((pend.at - emilNow.now) / 86400) + 1;
  const run = await post("admin", `/api/c/${ids.draftloom}/run`, { days });
  ok(`run ${days} days`, run.status === 200, run.d);
  const dl2 = (await get("admin", `/api/c/${ids.draftloom}/overview`)).d;
  ok("Emil moved to Pro at renewal", by(dl2, "Emil").plan.name === "Pro", by(dl2, "Emil").plan);
  const emilInv = (await get("admin", `/api/c/${ids.draftloom}/customer/${by(dl2, "Emil").id}`)).d;
  ok("Emil's coupon applies", emilInv.preview.discount > 0, emilInv.preview);
  const vox1 = (await get("admin", `/api/c/${ids.voxa}/overview`)).d, vp = vox1.customers.find((c) => c.pending);
  await post("admin", `/api/c/${ids.voxa}/run`, { days: Math.ceil((vp.pending.at - vox1.now) / 86400) + 1 });
  const vox2 = (await get("admin", `/api/c/${ids.voxa}/overview`)).d.customers.find((c) => c.id === vp.id);
  ok("after the renewal the customer pays today's price", !vox2.pending && vox2.plan.items.every((i) => !i.older) && vox2.plan.items.find((i) => i.item_id === longNote.item.id).unit_cents === longNote.rec, vox2.plan.items);
  for (const slug of ["draftloom", "voxa", "retouchly", "dubline"]) {
    const rec = (await get("admin", `/api/c/${ids[slug]}/reconcile`)).d;
    const bad = rec.filter((r) => Math.abs(r.diff) >= 1);
    ok(`${slug}: every invoice matches Stripe`, rec.length > 0 && bad.length === 0, bad.slice(0, 3));
  }
  const saf = (await get("admin", `/api/c/${ids.draftloom}/safety`)).d;
  ok("warnings came from Stripe alerts", saf.events.some((e) => /warning sent/.test(e.result)), saf.events.slice(0, 5));
  const dubSaf = (await get("admin", `/api/c/${ids.dubline}/safety`)).d;
  ok("100% warning reaches a customer with a small allowance (5 minutes)", dubSaf.events.some((e) => /^100% warning sent/.test(e.result || "")), dubSaf.events.filter((e) => /warning/.test(e.result || "")).slice(0, 6).map((e) => e.result));
  ok("grace credit after a failed card", saf.actions.some((a) => /Grace credit/.test(a.what)));
  ok("pause", (await post("admin", `/api/c/${ids.draftloom}/pause`, { paused: true })).d.paused === true);
  ok("settings save", (await post("admin", `/api/c/${ids.draftloom}/settings`, { target_margin: 55, rules: { bestPlan: false } })).d.target_margin === 55);

  // a company's own app sends usage with its API key
  const key = (await post("admin", `/api/c/${ids.retouchly}/api-key`)).d.key;
  const usage = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ customer: "shop@northwind.example", item: "auto_edit", quantity: 1, resources: { image_in_tokens: 800, image_out_tokens: 1600 } }) }).then((r) => r.json());
  ok("usage API costs the event", usage.accepted && usage.cost_cents > 2, usage);
  const badKey = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: "Bearer uiq_test_wrong", "Content-Type": "application/json" }, body: "{}" });
  ok("wrong API key refused", badKey.status === 401);

  // public sign-up through the pretend Checkout
  const pub = (await get("visitor", "/api/public/company/retouchly")).d;
  const su = await post("visitor", "/api/public/signup/retouchly", { plan_id: pub.plans[0].id, name: "New Shop", email: "new@shop.example", country: "US", password: "newshop-pass" });
  ok("sign-up opens Checkout", su.status === 200 && /stripe-mock\/checkout/.test(su.d.url), su.d);
  const sid = su.d.url.split("/").pop();
  const page = await req("visitor", "GET", `/stripe-mock/checkout/${sid}`);
  ok("checkout page shows", /Subscribe/.test(page.d));
  const paid = await req("visitor", "POST", `/stripe-mock/checkout/${sid}`, "email=new%40shop.example&name=New+Shop&card=4242424242424242", true);
  ok("paying redirects to welcome", paid.status === 303 && /welcome\?session=/.test(paid.headers.get("location")), paid.status);
  const fin = await get("visitor", `/api/public/finish?session=${sid}`);
  ok("sign-up finishes and logs in", fin.status === 200 && (await get("visitor", "/api/me")).d.user.role === "customer", fin.d);
  ok("new customer can log in later", (await post("newshop", "/api/login", { email: "new@shop.example", password: "newshop-pass" })).status === 200);
  const declined = await post("visitor2", "/api/public/signup/retouchly", { plan_id: pub.plans[0].id, name: "Bad Card", email: "bad@shop.example", password: "badcard-pass" });
  const dsid = declined.d.url.split("/").pop();
  ok("declined card stays on checkout", (await req("visitor2", "POST", `/stripe-mock/checkout/${dsid}`, "email=bad%40shop.example&name=Bad&card=4000000000000002", true)).status === 402);

  // UnitIQ's own fee
  const fees = (await get("admin", `/api/admin/fees/${ids.dubline}`)).d;
  ok("fee worked out", fees.length > 0 && fees[0].fee >= 2900, fees);
  ok("fee invoice charged", (await post("admin", "/api/admin/fee", { company_id: ids.dubline, month: fees[0].month })).status === 200);
  ok("fee marked invoiced", (await get("admin", `/api/admin/fees/${ids.dubline}`)).d[0].invoiced.status === "paid");

  // add a company from the admin form
  const nc = await post("admin", "/api/admin/companies", { name: "Acme Calls", sells: "Call summaries", unit: "call", cost_cents: 3, plan_name: "Standard", base_dollars: 29, included: 500, unit_cents: 8, finance_email: "fin@acme.example", finance_password: "acme-pass-1" });
  ok("add company", nc.status === 200 && nc.d.id, nc.d);
  ok("new company's finance login works", (await post("acme", "/api/login", { email: "fin@acme.example", password: "acme-pass-1" })).status === 200);



  // ---------- question a line ----------
  await post("maya", "/api/login", { email: "maya@example.com", password: "demo-pass-1" });

  const benView = (await get("maya", `/api/me/${mayaId}`)).d;
  const uLine = (benView.preview.lines || []).find((l) => l.usage && l.amount > 0);
  const baseLine = (benView.preview.lines || []).find((l) => !l.usage);
  ok("usage lines are marked on the customer's invoice", uLine && baseLine, benView.preview.lines);
  const qa = await post("maya", `/api/me/${mayaId}/question`, { line: uLine.text, amount_cents: uLine.amount, price_id: uLine.price_id, text: "I did not use this many" });
  ok("customer questions a usage line", qa.status === 200 && qa.d.id, qa.d);
  ok("the same line can't be asked twice while open", (await post("maya", `/api/me/${mayaId}/question`, { line: uLine.text, amount_cents: uLine.amount, text: "again" })).status === 400);
  ok("a line with no amount can't be questioned", (await post("maya", `/api/me/${mayaId}/question`, { line: "x", amount_cents: 0, text: "why" })).status === 400);
  ok("customer can't answer their own question", (await post("maya", `/api/c/${ids.dubline}/question/${qa.d.id}`, { action: "credit" })).status === 403);
  ok("finance of another company can't answer it", (await post("fin", `/api/c/${ids.dubline}/question/${qa.d.id}`, { action: "credit" })).status === 403);
  const homeQ = (await get("admin", `/api/c/${ids.dubline}/overview`)).d;
  ok("open questions show on the company home", homeQ.totals.openQuestions === 1 && by(homeQ, "Maya").openQuestions === 1);
  const cr = await post("admin", `/api/c/${ids.dubline}/question/${qa.d.id}`, { action: "credit", cents: 150, reply: "Sorry, a retry loop" });
  ok("finance credits a questioned line in Stripe", cr.status === 200 && cr.d.cents === 150, cr.d);
  ok("answered twice is refused", (await post("admin", `/api/c/${ids.dubline}/question/${qa.d.id}`, { action: "explain", reply: "something" })).status === 400);
  const benAfter = (await get("maya", `/api/me/${mayaId}`)).d;
  ok("the customer sees the answer and a credit", benAfter.questions[0].status === "credited" && /credited/.test(benAfter.inbox[0].subject) && benAfter.preview.credits >= 150, { q: benAfter.questions[0], mail: benAfter.inbox[0], credits: benAfter.preview.credits });
  // an unanswered question is credited in full before the invoice closes
  let chloe = null, cLine = null, qco = null, dlq = null;
  for (const slug of ["retouchly", "draftloom", "voxa"]) {
    const o = (await get("admin", `/api/c/${ids[slug]}/overview`)).d;
    for (const c of o.customers) { if (chloe) break; const v = (await get("admin", `/api/c/${ids[slug]}/customer/${c.id}`)).d; const l = (v.preview.lines || []).find((x) => x.usage && x.amount > 0); if (l) { chloe = c; cLine = l; qco = ids[slug]; dlq = o; } }
  }
  const q2 = await post("admin", `/api/me/${chloe.id}/question`, { line: cLine.text, amount_cents: cLine.amount, text: "Asked by phone" });
  ok("finance can log a question for a customer", q2.status === 200);
  await post("admin", `/api/c/${qco}/run`, { days: Math.ceil((chloe.periodEnd - dlq.now) / 86400) + 1 });
  const chloeQ = (await get("admin", `/api/c/${qco}/customer/${chloe.id}`)).d.questions[0];
  ok("unanswered question credited in full before the invoice closed", chloeQ.status === "credited" && chloeQ.credit_cents === cLine.amount && /Not answered/.test(chloeQ.reply), chloeQ);
  const rules = (await get("admin", `/api/c/${qco}/safety`)).d.rules;
  ok("rules panel lists the rules with what happened", rules.length === 7 && rules.some((r) => /1 question: 1 credited \(1 automatically\)/.test(r.seen)), rules.map((r) => r.seen));
  const dlRules = (await get("admin", `/api/c/${ids.draftloom}/safety`)).d.rules;
  ok("price rises recorded with their notice", dlRules.some((r) => /shortest notice (3\d|[4-9]\d) days/.test(r.seen)), dlRules[1]);
  // the industry library
  const lib = (await get("admin", "/api/admin/library")).d;
  ok("industry library lists the usage-priced ideas", lib.templates.length >= 35 && lib.demo.length === 4, lib.templates.length);
  const made = await post("admin", "/api/admin/library/medical-coding", { password: "lib-pass-123", days: 35 });
  ok("a library company is created in Stripe and played", made.status === 200, made.d);
  const mc = (await get("admin", `/api/c/${made.d.id}/overview`)).d;
  ok("it has industry, idea and three customers with different needs", mc.company.label === "Medical coding · Chartright" && mc.customers.length === 3 && new Set(mc.customers.map((c) => c.decision.status)).size >= 2, mc.customers.map((c) => c.decision.status));
  const mcRec = (await get("admin", `/api/c/${made.d.id}/reconcile`)).d;
  ok("its invoices match Stripe", mcRec.length > 0 && mcRec.every((r) => Math.abs(r.diff) < 1), mcRec.slice(0, 3));
  ok("its finance login works", (await post("mc", "/api/login", { email: made.d.finance, password: "lib-pass-123" })).status === 200);
  ok("a second copy gets its own name", (await post("admin", "/api/admin/library/medical-coding", { days: 0 })).status === 200);


  // ---------- messages: emails, notices, the bell, webhooks and the events API ----------
  const msgs = (await get("admin", `/api/c/${ids.dubline}/messages`)).d;
  ok("emails are saved as files in test mode", msgs.email.mode === "file" && msgs.toCustomers.length > 0 && msgs.toCustomers.some((m) => /Saved as data\/mail\//.test(m.email_status || "")) && msgs.toCustomers.some((m) => /Demo history/.test(m.email_status || "")), msgs.toCustomers.slice(0, 2).map((m) => m.email_status));
  ok("the .eml file exists", fs.readdirSync(path.join(tmp, "mail", "dubline")).some((f) => f.endsWith(".eml")));
  ok("the company gets notices (question, credit, usage limit)", ["question", "usage_limit"].every((k) => msgs.toTeam.some((n) => n.kind === k)), [...new Set(msgs.toTeam.map((n) => n.kind))]);
  ok("every email and notice is also an event for the company's tools", msgs.toTools.some((e) => e.type === "message.sent") && msgs.toTools.some((e) => e.type === "notice.question"), [...new Set(msgs.toTools.map((e) => e.type))]);
  const finBell = (await get("admin", `/api/bell?cid=${ids.dubline}`)).d;
  ok("the bell counts unread notices", finBell.unread > 0 && finBell.items.length > 0);
  await post("admin", "/api/bell/read", { cid: ids.dubline });
  ok("mark all read clears the bell", (await get("admin", `/api/bell?cid=${ids.dubline}`)).d.unread === 0);
  const mayaBell = (await get("maya", "/api/bell")).d;
  ok("a customer's bell shows their emails", mayaBell.items.length > 0 && mayaBell.unread > 0, mayaBell.unread);
  ok("a customer can't read a company's bell", (await get("maya", `/api/bell?cid=${ids.dubline}`)).d.items.every((i) => i.subject));
  ok("a customer can't see the Messages page", (await get("maya", `/api/c/${ids.dubline}/messages`)).status === 403);
  const wh = await post("admin", `/api/c/${ids.dubline}/webhook`, { useTestReceiver: true });
  ok("webhook address and signing secret set", wh.status === 200 && /hooks\/test/.test(wh.d.url) && /^uiqwh_/.test(wh.d.secret), wh.d);
  const ping = await post("admin", `/api/c/${ids.dubline}/webhook/test`, {});
  ok("a test event is posted and accepted", /: 200$/.test(ping.d.status), ping.d);
  await post("admin", `/api/c/${ids.dubline}/run`, { days: 3 });
  await new Promise((r) => setTimeout(r, 600));
  const rec = (await get("admin", `/api/c/${ids.dubline}/messages`)).d.received;
  ok("the test receiver got signed events", rec.length >= 1 && rec.every((r) => r.signature_ok === 1), rec.slice(0, 3));
  const bad = await fetch(B + `/hooks/test/${ids.dubline}`, { method: "POST", headers: { "UnitIQ-Signature": "t=1,v1=00" }, body: "{}" });
  ok("a forged event is refused", bad.status === 400);
  const dkey = (await post("admin", `/api/c/${ids.dubline}/api-key`)).d.key;
  const evs = await fetch(B + "/api/v1/events?after=0&limit=5", { headers: { Authorization: `Bearer ${dkey}` } }).then((r) => r.json());
  ok("events can be read with the API key", evs.data.length === 5 && evs.data[0].type && evs.has_more, evs);
  const msgApi = await fetch(B + "/api/v1/messages?after=0", { headers: { Authorization: `Bearer ${dkey}` } }).then((r) => r.json());
  ok("emails can be read with the API key", msgApi.data.length > 0 && msgApi.data[0].subject);
  ok("events API needs a key", (await fetch(B + "/api/v1/events")).status === 401);


  // ---------- real email through any mail server (SMTP), and the guided scenarios ----------
  const net = require("net"), gotMail = [];
  const smtpSrv = net.createServer((c) => { let data = false, body = ""; c.write("220 test\r\n"); c.on("data", (d) => { const t = d.toString(); if (data) { body += t; if (body.endsWith("\r\n.\r\n")) { data = false; gotMail.push(body); c.write("250 ok\r\n"); } return; } for (const line of t.split("\r\n").filter(Boolean)) { if (/^EHLO/.test(line)) c.write("250 test\r\n"); else if (/^MAIL|^RCPT/.test(line)) c.write("250 ok\r\n"); else if (line === "DATA") { data = true; c.write("354 go\r\n"); } else if (line === "QUIT") { c.write("221 bye\r\n"); c.end(); } } }); });
  await new Promise((r) => smtpSrv.listen(2526, r));
  Object.assign(process.env, { EMAIL_MODE: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: "2526", EMAIL_FROM: "billing@test.example" });
  const juniperEmail = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d.customers[0];
  await post("admin", `/api/c/${ids.retouchly}/credit`, { customer_id: juniperEmail.id, cents: 100, reason: "Test of real email" });
  await new Promise((r) => setTimeout(r, 500));
  const sentRow = (await get("admin", `/api/c/${ids.retouchly}/messages`)).d.toCustomers[0];
  ok("emails go out through a mail server (SMTP)", gotMail.length >= 1 && /Subject: A \$1\.00 credit was added/.test(gotMail[0]) && /Sent through 127\.0\.0\.1/.test(sentRow.email_status), { gotMail: gotMail.length, status: sentRow.email_status });
  Object.assign(process.env, { SMTP_PORT: "2599" });
  await post("admin", `/api/c/${ids.retouchly}/credit`, { customer_id: juniperEmail.id, cents: 100, reason: "Mail server down" });
  await new Promise((r) => setTimeout(r, 600));
  const failRow = (await get("admin", `/api/c/${ids.retouchly}/messages`)).d.toCustomers[0];
  ok("a mail server that is down is recorded, not fatal", /^Not sent/.test(failRow.email_status || ""), failRow.email_status);
  process.env.EMAIL_MODE = "file"; smtpSrv.close();
  const sc = (await get("anon", "/api/public/scenarios")).d;
  ok("guided scenarios resolve to real pages", sc.scenarios.length >= 6 && sc.scenarios.some((x) => /^#\/c\/\d+\/safety$/.test(x.go)) && sc.scenarios.some((x) => /^#\/me\/\d+$/.test(x.go)), sc.scenarios.map((x) => x.go));

  // ---------- more rules and edge cases ----------
  const ret2 = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d;
  const rosa = by(ret2, "Atelier"), north = by(ret2, "Northwind"), kettle = by(ret2, "Kettle"), juniper = by(ret2, "Juniper");
  // pause stops the automatic plan move, resume lets it happen
  await post("admin", `/api/c/${ids.retouchly}/pause`, { paused: true });
  await post("admin", `/api/me/${rosa.id}/prefs`, { auto: true });
  await post("admin", `/api/c/${ids.retouchly}/run`, { days: 1 });
  ok("paused: no automatic move", !(await get("admin", `/api/c/${ids.retouchly}/overview`)).d.customers.find((c) => c.id === rosa.id).pending);
  await post("admin", `/api/c/${ids.retouchly}/pause`, { paused: false });
  await post("admin", `/api/c/${ids.retouchly}/run`, { days: 1 });
  const rosaNow = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d.customers.find((c) => c.id === rosa.id);
  ok("keep-me-cheapest moves the customer at renewal", rosaNow.pending && rosaNow.pending.planName === "Studio", rosaNow.pending);
  const rosaLog = (await get("admin", `/api/c/${ids.retouchly}/customer/${rosa.id}`)).d.actions;
  ok("the move was made by UnitIQ, not a person", rosaLog.some((a) => /cheapest plan/.test(a.who)), rosaLog.slice(0, 3));
  // a customer switches down at renewal
  const studio = (await get("admin", `/api/c/${ids.retouchly}/plans`)).d.find((p) => p.key === "seller");
  ok("customer chooses a plan for their renewal", (await post("admin", `/api/me/${kettle.id}/switch`, { plan_id: studio.id })).status === 200);
  // undo a scheduled move
  await post("admin", `/api/me/${north.id}/switch`, { plan_id: (await get("admin", `/api/c/${ids.retouchly}/plans`)).d.find((p) => p.key === "studio").id });
  const nAct = (await get("admin", `/api/c/${ids.retouchly}/customer/${north.id}`)).d.actions.find((a) => a.undo && !a.undone_at);
  ok("undo a scheduled move", (await post("admin", `/api/c/${ids.retouchly}/undo`, { action_id: nAct.id })).status === 200 && !(await get("admin", `/api/c/${ids.retouchly}/overview`)).d.customers.find((c) => c.id === north.id).pending);
  const until = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d.customers.find((c) => c.id === kettle.id).periodEnd;
  const rnow = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d.now;
  await post("admin", `/api/c/${ids.retouchly}/run`, { days: Math.ceil((until - rnow) / 86400) + 1 });
  const ret3 = (await get("admin", `/api/c/${ids.retouchly}/overview`)).d;
  ok("Kettle on Seller after renewal", ret3.customers.find((c) => c.id === kettle.id).plan.name === "Seller");
  ok("Atelier Rosa on Studio after renewal", ret3.customers.find((c) => c.id === rosa.id).plan.name === "Studio");
  const recR = (await get("admin", `/api/c/${ids.retouchly}/reconcile`)).d;
  ok("retouchly invoices still match after plan changes", recR.every((r) => Math.abs(r.diff) < 1), recR.filter((r) => Math.abs(r.diff) >= 1).slice(0, 3));
  // automatic money-saving suggestions (Voxa sends them automatically)
  const voxSafety = (await get("admin", `/api/c/${ids.voxa}/safety`)).d;
  ok("automatic money-saving suggestion sent", voxSafety.actions.some((a) => /Sent automatically/.test(a.what)), voxSafety.actions.slice(0, 5).map((a) => a.what));
  ok("best-plan credit given at a period end", (await get("admin", `/api/c/${ids.dubline}/safety`)).d.actions.some((a) => /Best-plan check/.test(a.what)));
  // usage API edge cases
  await post("admin", `/api/me/${juniper.id}/prefs`, { cap_cents: 100 });
  const capRes = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ customer: "juniper@example.com.au", item: "auto_edit", resources: { image_out_tokens: 1500 } }) }).then((r) => r.json());
  ok("spending cap holds new work", capRes.accepted === false && capRes.reason === "cap_reached", capRes);
  await post("admin", `/api/me/${juniper.id}/prefs`, { cap_cents: 0 });
  const failRes = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ customer: "juniper@example.com.au", item: "auto_edit", success: false, resources: { image_out_tokens: 1500 } }) }).then((r) => r.json());
  const lastCall = (await get("admin", `/api/c/${ids.retouchly}/safety`)).d.calls[0];
  ok("failed attempt is costed but not billed", failRes.accepted && failRes.cost_cents > 0 && !/meter_events/.test(lastCall.path), { failRes, lastCall });
  const badItem = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ customer: "juniper@example.com.au", item: "nope" }) });
  ok("unknown item refused with a reason", badItem.status === 400 && /auto_edit/.test((await badItem.json()).error));
  const badCust = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ customer: "nobody@x.com", item: "auto_edit" }) });
  ok("unknown customer refused", badCust.status === 400);
  // finance adds a customer
  const splans = (await get("admin", `/api/c/${ids.retouchly}/plans`)).d.filter((p) => p.open);
  const added = await post("admin", `/api/c/${ids.retouchly}/customers`, { name: "Added Shop", email: "added@shop.example", country: "GB", plan_id: splans[0].id, card: "ok", daily: { auto_edit: 5, retouch: 0 } });
  ok("finance adds a customer", added.status === 200 && added.d.id, added.d);
  await post("admin", `/api/c/${ids.retouchly}/run`, { days: 2 });
  ok("added customer gets usage and a subscription", (await get("admin", `/api/c/${ids.retouchly}/customer/${added.d.id}`)).d.qty && Object.values((await get("admin", `/api/c/${ids.retouchly}/customer/${added.d.id}`)).d.qty).some((v) => v > 0));
  ok("duplicate customer email refused", (await post("admin", `/api/c/${ids.retouchly}/customers`, { name: "X", email: "added@shop.example", plan_id: splans[0].id })).status === 400);
  // settings checks
  ok("notice under 30 days refused", (await post("admin", `/api/c/${ids.voxa}/settings`, { notice_days: 10 })).status === 400);
  ok("fee can't be billed twice", (await post("admin", "/api/admin/fee", { company_id: ids.dubline, month: fees[0].month })).status === 400);
  ok("sign-up with a used email refused", (await post("visitor3", "/api/public/signup/retouchly", { plan_id: pub.plans[0].id, name: "Dup", email: "new@shop.example", password: "whatever-1" })).status === 400);
  ok("portal page shows invoices", /Invoices/.test((await req("cus", "GET", "/stripe-mock/portal/" + ((await post("cus", `/api/me/${benId}/portal`)).d.url || "").split("/").pop())).d));
  // who may do what
  ok("customer can't run the clock", (await post("cus", `/api/c/${ids.draftloom}/run`, { days: 1 })).status === 403);
  ok("customer can't add credit", (await post("cus", `/api/c/${ids.draftloom}/credit`, { customer_id: benId, cents: 100 })).status === 403);
  ok("finance can't open admin pages", (await get("fin", "/api/admin/overview")).status === 403);
  ok("finance can't open another company's customer", (await get("fin", `/api/me/${benId}`)).status === 403);
  ok("finance can't change another company's settings", (await post("fin", `/api/c/${ids.draftloom}/settings`, { target_margin: 10 })).status === 403);
  // a real company with no simulated usage
  const acme = nc.d.id;
  const aplans = (await get("acme", `/api/c/${acme}/plans`)).d;
  const acust = await post("acme", `/api/c/${acme}/customers`, { name: "Clinic One", email: "clinic@one.example", country: "US", plan_id: aplans[0].id, card: "ok" });
  ok("new company adds its first customer", acust.status === 200, acust.d);
  await post("acme", `/api/c/${acme}/run`, { days: 3 });
  ok("no simulated usage for a real company", Object.keys((await get("acme", `/api/c/${acme}/customer/${acust.d.id}`)).d.qty).length === 0);
  const akey = (await post("acme", `/api/c/${acme}/api-key`)).d.key;
  const ause = await fetch(B + "/api/v1/usage", { method: "POST", headers: { Authorization: `Bearer ${akey}`, "Content-Type": "application/json" }, body: JSON.stringify({ customer: "clinic@one.example", item: "call", quantity: 3, resources: { ai_cost: 3 } }) }).then((r) => r.json());
  ok("its app sends usage and gets the cost back", ause.accepted && Math.abs(ause.cost_cents - 9) < 0.001, ause);
  ok("logout", (await post("cus", "/api/logout")).status === 200 && !(await get("cus", "/api/me")).d.user);

  // webhooks
  const forged = await fetch(B + "/webhook", { method: "POST", body: JSON.stringify({ id: "evt_x", type: "invoice.paid", data: { object: {} } }), headers: { "stripe-signature": "t=1,v1=abc" } });
  ok("forged webhook rejected", forged.status === 400);

  // screens load
  const htmlPage = await (await fetch(B + "/")).text();
  ok("app page served", /<main id="app">/.test(htmlPage));
  ok("app script served", (await fetch(B + "/app.js")).status === 200);

  console.log(fails ? `\n${fails} of ${n} FAILED` : `\nALL ${n} PASSED`);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
