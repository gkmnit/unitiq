// Every company in the industry library, created in the pretend Stripe and played for 35 days.
// Run:  node test/industries.js   (its own temporary database; your data is never touched)
const path = require("path"), os = require("os"), fs = require("fs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mg-ind-"));
Object.assign(process.env, { STRIPE_MODE: "mock", MG_DB: path.join(tmp, "t.db"), MG_MOCK_FILE: path.join(tmp, "mock.json"), MG_MAIL_DIR: path.join(tmp, "mail"), PORT: "14344", HOST: "127.0.0.1", MG_ADMIN_EMAIL: "admin@test.local", MG_ADMIN_PASSWORD: "admin-pass-1", MG_DEMO_PASSWORD: "demo-pass-1" });
const { execFileSync } = require("child_process");
let fails = 0, n = 0;
const ok = (name, cond, extra) => { n++; console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra !== undefined ? " :: " + JSON.stringify(extra).slice(0, 300) : ""}`); if (!cond) fails++; };

(async () => {
  execFileSync(process.execPath, [path.join(__dirname, "..", "setup.js"), "--fresh", "--yes", "--days", "0"], { env: process.env, stdio: "pipe" });
  const { start, server } = require("../server.js");
  start();
  await new Promise((r) => setTimeout(r, 300));
  const B = "http://127.0.0.1:14344";
  let cookie = "";
  const call = async (method, p, body) => {
    const r = await fetch(B + p, { method, headers: { "Content-Type": "application/json", Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    return { status: r.status, d: await r.json() };
  };
  await call("POST", "/api/login", { email: "admin@test.local", password: "admin-pass-1" });
  const lib = (await call("GET", "/api/admin/library")).d;
  const seen = { losing: 0, save: 0 };
  // optional range, for slow machines:  node test/industries.js 0 20
  const from = Number(process.argv[2] || 0), to = Number(process.argv[3] || lib.templates.length);
  const list = lib.templates.slice(from, to);
  for (const t of list) {
    const r = await call("POST", `/api/admin/library/${t.slug}`, { days: 35 });
    if (r.status !== 200) { ok(t.idea, false, r.d); continue; }
    const o = (await call("GET", `/api/c/${r.d.id}/overview`)).d;
    const rec = (await call("GET", `/api/c/${r.d.id}/reconcile`)).d;
    const st = o.customers.map((c) => c.decision.status);
    if (st.includes("Losing money") || st.includes("Low profit")) seen.losing++;
    if (st.includes("Save them money")) seen.save++;
    ok(`${t.industry}: bills in Stripe and matches to the cent (${st.join(", ")})`, o.totals.projRevenue > 0 && o.totals.projCost > 0 && rec.length >= 3 && rec.every((x) => Math.abs(x.diff) < 1), { totals: o.totals, rec: rec.filter((x) => Math.abs(x.diff) >= 1).slice(0, 2) });
  }
  ok(`losing or low-profit customers found in most industries (${seen.losing} of ${list.length})`, seen.losing >= list.length * 0.6);
  ok(`overpaying customers found in most industries (${seen.save} of ${list.length})`, seen.save >= list.length * 0.5);
  console.log(fails ? `\n${fails} of ${n} FAILED` : `\nALL ${n} PASSED`);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log("CRASH", e); process.exit(1); });
