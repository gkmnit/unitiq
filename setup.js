// One-time set-up. Creates the database, loads the demo data from seed/demo-data.json, creates the
// logins, sets everything up in Stripe (the pretend one, or your sandbox) and plays some history.
//
//   node setup.js            asks for your admin email and passwords
//   node setup.js --fresh    deletes the old database first and starts clean
//   node setup.js --days 45  how many days of history to play (default 45)
require("./lib/env");
const fs = require("fs");
const path = require("path");
const readline = require("readline/promises");

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

async function ask(rl, q, def) {
  if (!rl) return def;
  const a = (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim();
  return a || def;
}

async function main() {
  const mode = (process.env.STRIPE_MODE || "mock").toLowerCase();
  const dbFile = process.env.MG_DB || path.join(__dirname, "data", (process.env.STRIPE_MODE || "mock").toLowerCase() === "sandbox" ? "stripe-sandbox.db" : "unitiq.db");
  const mockFile = process.env.MG_MOCK_FILE || path.join(__dirname, "data", "mock-stripe.json");
  let fresh = flag("--fresh");
  if (!fresh && fs.existsSync(dbFile)) {
    // a set-up that stopped part way (Stripe was slow, the window was closed): carry on from there
    const db0 = require("./lib/db"); db0.open();
    const done = db0.setting("setup", null);
    if (!done && db0.get("select count(*) n from companies").n > 0) return finish(db0, mode);
    if (done && flag("--finish")) return; // already finished: nothing to say
    if (!process.stdin.isTTY || flag("--yes")) { console.log("\nA database already exists. Run  node setup.js --fresh  to start again from the demo data.\n"); return; }
    const rl0 = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl0.question("\nA database already exists. Delete it and start again from the demo data? Type yes to confirm: ")).trim().toLowerCase();
    rl0.close();
    if (a !== "yes" && a !== "y") { console.log("Nothing changed.\n"); return; }
    fresh = true;
  }
  if (fresh) {
    for (const f of [dbFile, dbFile + "-wal", dbFile + "-shm", ...(mode === "mock" ? [mockFile] : [])]) { try { fs.rmSync(f, { force: true }); } catch (e) { throw new Error(`Could not delete ${f}. Close UnitIQ (the START window) and try again.`); } }
  }
  const db = require("./lib/db");
  const auth = require("./lib/auth");
  const E = require("./lib/engine");
  const { createCompany } = require("./lib/companies");
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "seed", "demo-data.json"), "utf8"));

  console.log(`\nUnitIQ set-up. Stripe mode: ${mode === "mock" ? "pretend Stripe (no account needed)" : "your Stripe sandbox"}\n`);
  if (mode !== "mock" && !/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY || "")) throw new Error("STRIPE_MODE is sandbox but STRIPE_SECRET_KEY is not a test key (it should start with sk_test_). Check the .env file.");

  const rl = flag("--yes") || !process.stdin.isTTY ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
  const adminEmail = process.env.MG_ADMIN_EMAIL || (await ask(rl, "Your admin login email", "admin@unitiq.local"));
  let adminPw = process.env.MG_ADMIN_PASSWORD || (await ask(rl, "Admin password (press Enter for Password@123)", "Password@123"));
  while (!adminPw || adminPw.length < 8) { if (!rl) throw new Error("Set MG_ADMIN_PASSWORD to at least 8 characters"); adminPw = await ask(rl, "At least 8 characters, please", ""); }
  let demoPw = process.env.MG_DEMO_PASSWORD || (await ask(rl, "Password for all demo company and customer logins (press Enter for Password@123)", "Password@123"));
  if (demoPw.length < 8) demoPw = "Password@123";
  if (rl) rl.close();

  db.open();
  E.wireMock((fn) => fn()); // during set-up, pretend-Stripe messages are handled as they arrive
  db.setSetting("fee", seed.platform.fee);
  auth.createUser({ email: adminEmail, name: "UnitIQ admin", password: adminPw, role: "admin" });

  // the demo's past emails are history: they are stored, not sent or saved as files
  const emailMode = process.env.EMAIL_MODE; process.env.EMAIL_MODE = "setup";
  console.log("Loading demo companies from seed/demo-data.json");
  const ids = [];
  for (const co of seed.companies) ids.push([createCompany(co, demoPw), co]);
  // a few more from the industry library, so the dashboard shows people's time and compute as well as AI
  const lib = JSON.parse(fs.readFileSync(path.join(__dirname, "seed", "industries.json"), "utf8"));
  for (const slug of lib.preload || []) {
    const t = lib.templates.find((x) => x.slug === slug);
    if (t) { const co = { ...t, finance: { email: `finance@${slug}.example`, name: `${t.name} finance` } }; ids.push([createCompany(co, demoPw), co]); }
  }

  console.log("Setting up Stripe");
  await E.setupPlatform();
  for (const [cid, co] of ids) {
    process.stdout.write(`  ${co.industry || co.name} (${co.name}): meters, prices and customers ... `);
    await E.setupCompanyStripe(cid);
    for (const cu of co.customers) {
      const p = db.get("select id from plans where company_id = ? and key = ?", cid, cu.plan);
      const c = await E.addCustomer(cid, { name: cu.name, email: cu.email, country: cu.country, plan_id: p.id, profile: cu.profile, card: cu.card, password: demoPw }, "setup");
      if (cu.economy) db.run("update customers set economy = 1 where id = ?", c.id);
    }
    console.log("done");
  }

  const days = Number(opt("--days", 45));
  const target = Math.max(...ids.map(([cid]) => E.simNow(E.company(cid)))) + days * 86400;
  db.setSetting("setup_target", target);
  if (days > 0) await play(E, db, ids.map(([cid]) => cid), target, mode);
  db.setSetting("setup", { at: new Date().toISOString(), mode });
  if (emailMode === undefined) delete process.env.EMAIL_MODE; else process.env.EMAIL_MODE = emailMode;
  await new Promise((r) => setTimeout(r, 300)); // let the last Stripe events finish
  db.close();

  console.log(`\nAll set.\n\nStart the app:   node server.js   (or double-click START.cmd)\nThen open:       http://localhost:${process.env.PORT || 4242}\n`);
  console.log(`Logins\n  You (admin):        ${adminEmail}  /  ${adminPw === demoPw ? demoPw : "the password you chose"}`);
  for (const [, co] of ids) console.log(`  ${(co.industry || co.name).padEnd(24)} finance:  ${co.finance.email}  /  ${demoPw}`);
  console.log(`  Any demo customer:  their email (see the app)  /  ${demoPw}\n`);
}

// Play every company's days up to the target time. With real Stripe, three companies at a time,
// because Stripe moves each test clock on its own and that is the slow part.
async function play(E, db, cids, target, mode) {
  const todo = cids.filter((cid) => E.simNow(E.company(cid)) < target - 3600);
  if (!todo.length) return;
  console.log(`Playing usage up to ${new Date(target * 1000).toDateString()}${mode === "mock" ? "" : ". Stripe moves its test clocks slowly: this can take 20 to 40 minutes. Leave this window open."}`);
  const one = async (cid) => {
    const c = E.company(cid), name = c.industry || c.name;
    while (E.simNow(E.company(cid)) < target - 3600) {
      const left = Math.ceil((target - E.simNow(E.company(cid))) / 86400);
      await E.runDays(cid, Math.min(left, 62));
    }
    console.log(`  ${name}: done`);
  };
  const width = mode === "mock" ? 1 : 3;
  const queue = [...todo];
  await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await one(queue.shift()); }));
}
async function finish(db, mode) {
  const E = require("./lib/engine");
  E.wireMock((fn) => fn());
  const cids = db.all("select id from companies order by id").map((r) => r.id);
  const target = db.setting("setup_target", null) || Math.max(...cids.map((cid) => E.simNow(E.company(cid))));
  console.log("\nCarrying on with the set-up that stopped part way.");
  process.env.EMAIL_MODE = "setup";
  await play(E, db, cids, target, mode);
  db.setSetting("setup", { at: new Date().toISOString(), mode });
  await new Promise((r) => setTimeout(r, 300));
  db.close();
  console.log("\nAll set. Every login uses the password you chose in set-up (normally Password@123).\n");
}

main().catch((e) => { console.error("\nSet-up stopped: " + e.message + "\nDouble-click the START file again: it carries on from where it stopped.\n"); process.exit(1); });
