// Adds the extra demo customers (each with its own use case, many in their own language) to the
// database you already have, in Stripe too, and gives every customer a one-line use case.
// Safe to run again: customers that already exist are left as they are.
//
//   node add-customers.js            practice mode (pretend Stripe)
//   set STRIPE_MODE=sandbox first    for your Stripe sandbox (the START REAL STRIPE launcher does this)
require("./lib/env");
const db = require("./lib/db");
const E = require("./lib/engine");
const { serial } = require("./lib/queue");
const fs = require("fs"), path = require("path");
const { createCompany } = require("./lib/companies");
const PW = process.env.MG_DEMO_PASSWORD || "Password@123";

// slug, plan key, name, email, country, language, use case, usage { item key: amount }
const NEW = [
  ["draftloom", "starter", "Lucía Fernández", "lucia@zapateria.example", "ES", "es", "Writes product descriptions for her online shoe shop", { credit: 950 }],
  ["draftloom", "pro", "Priya Sharma", "priya@yogastudio.example", "IN", "hi", "Drafts weekly newsletters for a yoga studio", { credit: 420 }],
  ["draftloom", "starter", "Ahmed Raza", "ahmed@newsdesk.example", "PK", "ur", "Writes Urdu and English captions for a news page", { credit: 1650 }],
  ["draftloom", "pro", "Grace Kim", "grace@grantwriters.example", "US", "en", "Writes grant applications for nonprofits", { credit: 2920 }],
  ["voxa", "payg", "Karim Haddad", "karim@example.lb", "LB", "ar", "Sends voice notes to his parents, translated into Arabic", { note_short: 120, note_long: 28 }],
  ["voxa", "family", "Camille Dubois", "camille@example.fr", "FR", "fr", "Records bedtime stories for grandchildren abroad", { note_short: 72, note_long: 6 }],
  ["retouchly", "seller", "Beatriz Santos", "beatriz@joias.example", "BR", "pt", "Edits photos for her handmade jewellery shop", { auto_edit: 285, retouch: 4 }],
  ["retouchly", "studio", "Rohan Mehta", "rohan@spicebrand.example", "IN", "hi", "Cleans up product shots for a spice brand", { auto_edit: 190, retouch: 3 }],
  ["dubline", "creator", "Diego Ramírez", "diego@cocina.example", "MX", "es", "Dubs his Mexican cooking videos into English", { finished_minute: 7 }],
  ["dubline", "creator", "Fatima Noor", "fatima@tutors.example", "PK", "ur", "Dubs online tutoring videos for students abroad", { finished_minute: 4 }],
  ["medical-coding", "payg", "Clinique Saint-Jean", "factures@saintjean.example", "FR", "fr", "Codes outpatient visits for a small clinic", { chart: 72 }],
  ["medical-coding", "monthly", "Hospital Vida", "facturacion@hospitalvida.example", "ES", "es", "Codes emergency room charts overnight", { chart: 46 }],
  ["call-audits", "payg", "Al Noor Telecom", "billing@alnoor.example", "SA", "ar", "Scores Arabic customer support calls", { call: 90 }],
  ["call-audits", "monthly", "Sapna Call Centre", "accounts@sapna.example", "IN", "hi", "Audits outbound sales calls for an insurance agency", { call: 56 }],
  ["translation-new", "payg", "Editora Horizonte", "financeiro@horizonte.example", "BR", "pt", "Translates children's books into Portuguese", { new_word: 15000, fuzzy_word: 2000 }],
  ["translation-new", "payg", "Northgate 1", "northgate1@translation-new-client.example", "US", "en", "Translates hotel listings for a travel site in Mexico", { new_word: 16000, fuzzy_word: 3000 }],
  ["translation-new", "payg", "Northgate 2", "northgate2@translation-new-client.example", "US", "en", "Translates vacation rental listings into Spanish", { new_word: 14500, fuzzy_word: 2500 }],
  ["translation-new", "payg", "Northgate 3", "northgate3@translation-new-client.example", "GB", "en", "Translates cruise brochures into German", { new_word: 18500, fuzzy_word: 4000 }],
  ["translation-new", "payg", "Northgate 4", "northgate4@translation-new-client.example", "CA", "en", "Translates airline help pages into French", { new_word: 13500, fuzzy_word: 2000 }],
  ["translation-new", "payg", "Northgate 5", "northgate5@translation-new-client.example", "AU", "en", "Translates tour guides' scripts into Japanese", { new_word: 20000, fuzzy_word: 5000 }],
  ["translation-new", "payg", "Lahore Legal Associates", "accounts@lahorelegal.example", "PK", "ur", "Translates contracts between Urdu and English", { new_word: 3000, exact_word: 800 }],
  ["clean-compute", "monthly", "Atlas Robotics", "finance@atlasrobotics.example", "US", "en", "Trains vision models for warehouse robots", { gpu_hour: 26 }],
  ["clean-compute", "payg", "Studio Lumière", "compta@studiolumiere.example", "FR", "fr", "Renders 3D animation frames overnight", { gpu_hour: 22, clean_hour: 10 }],
];

// customers who already changed plan this period, for real in Stripe, so the dashboard shows moves up and down
// slug, from plan, to plan, name, email, country, language, use case, usage
const MOVERS = [
  ["draftloom", "starter", "pro", "Nadia Petrova", "nadia@shopcopy.example", "DE", "en", "Writes product pages for a furniture marketplace", { credit: 2400 }],
  ["draftloom", "starter", "pro", "Kofi Mensah", "kofi@ledgerlearn.example", "GB", "en", "Writes lesson plans for an online finance course", { credit: 1900 }],
  ["draftloom", "starter", "pro", "Valentina Rossi", "valentina@viaggi.example", "ES", "es", "Writes travel itineraries for a tour agency", { credit: 2100 }],
  ["draftloom", "pro", "starter", "Hiroshi Tanaka", "hiroshi@haiku.example", "US", "en", "Polishes a monthly poetry newsletter", { credit: 300 }],
  ["draftloom", "pro", "starter", "Olivia Brown", "olivia@weddingwords.example", "GB", "en", "Writes wedding speeches, mostly in summer", { credit: 450 }],
  ["voxa", "payg", "family", "Mei Lin", "mei@example.sg", "SG", "en", "Keeps three generations in touch between Singapore and Toronto", { note_short: 150, note_long: 30 }],
  ["retouchly", "seller", "studio", "Lumen Studio", "hello@lumenstudio.example", "FR", "fr", "Retouches catalogues for three fashion brands", { auto_edit: 1300, retouch: 12 }],
  ["retouchly", "studio", "seller", "Pixel and Pine", "team@pixelpine.example", "US", "en", "Edits photos for a small furniture shop", { auto_edit: 150, retouch: 2 }],
  ["dubline", "creator", "studio", "Andes Media", "studio@andesmedia.example", "MX", "es", "Dubs a weekly documentary series", { finished_minute: 35 }],
  ["dubline", "studio", "creator", "Clara Vogel", "clara@example.de", "DE", "en", "Dubs the odd conference talk", { finished_minute: 3 }],
  ["medical-coding", "payg", "monthly", "Bayview Clinic", "billing@bayview.example", "US", "en", "Codes family medicine visits", { chart: 80 }],
  ["call-audits", "payg", "monthly", "Northline Support", "ops@northline.example", "IN", "hi", "Scores support calls for a telecom", { call: 95 }],
  ["translation-new", "payg", "monthly", "Linguaverde", "admin@linguaverde.example", "BR", "pt", "Translates e-learning courses", { new_word: 18000 }],
  ["clean-compute", "payg", "monthly", "Orbit Labs", "finance@orbitlabs.example", "AE", "ar", "Trains satellite image models", { gpu_hour: 30 }],
  ["voxa", "family", "payg", "Tom Becker", "tom@example.de", "DE", "en", "Sends a voice note home once a week", { note_short: 6, note_long: 1 }],
  ["medical-coding", "monthly", "payg", "Riverside Physio", "admin@riversidephysio.example", "GB", "en", "Codes a handful of physiotherapy visits", { chart: 12 }],
  ["call-audits", "monthly", "payg", "Casa Seguros", "calidad@casaseguros.example", "ES", "es", "Spot-checks a few insurance sales calls", { call: 10 }],
  ["translation-new", "monthly", "payg", "Maison Lefèvre", "contact@maisonlefevre.example", "FR", "fr", "Translates a seasonal wine catalogue", { new_word: 2500 }],
  ["clean-compute", "monthly", "payg", "Quill Analytics", "ops@quillanalytics.example", "US", "en", "Runs a small forecasting job each week", { gpu_hour: 4 }],
];

// upgrade stories kept for the live demo: the finance team sends these suggestions from the dashboard
const HEROES = ["northgate1@translation-new-client.example", "northgate2@translation-new-client.example", "northgate3@translation-new-client.example", "northgate4@translation-new-client.example", "northgate5@translation-new-client.example", "ahmed@newsdesk.example", "karim@example.lb", "factures@saintjean.example", "billing@alnoor.example", "financeiro@horizonte.example", "compta@studiolumiere.example"];

// one line for every customer already in the demo data
const CASES = {
  "ana@example.com": "Writes blog posts for her bakery's website", "ben@example.co.uk": "Drafts cover letters while job hunting",
  "chloe@example.com": "Writes social posts for three restaurant clients", "billing@devstudio.example": "Generates API documentation for a software agency",
  "emil@example.com": "Ghostwrites long LinkedIn articles every day", "fatima@example.co.uk": "Writes school reports for a tutoring business",
  "meera@example.co.uk": "Sends voice notes to her grandmother in Chennai", "okonkwo@example.com": "Keeps a family of five in touch across three countries",
  "lucia@example.it": "Translates voice messages for her parents in Naples", "arjun@example.ca": "Shares daily updates with family in Gujarat",
  "sofia@example.ae": "Sends long voice letters to friends in Lebanon",
  "shop@northwind.example": "Removes backgrounds from pottery photos", "hello@atelierrosa.example": "Retouches a new fashion collection every week",
  "team@kettleco.example": "Edits a homeware catalogue for marketplaces", "juniper@example.com.au": "Fixes colour on art print listings",
  "maya@example.com": "Dubs travel vlogs into Spanish", "ops@learnwell.example": "Dubs online courses into four languages",
  "tomas@example.com.br": "Dubs gaming streams into English", "studio@brightpath.example": "Dubs documentaries for streaming platforms",
};
const SLUG_CASES = {
  "medical-coding": ["Codes charts for a chain of urgent care centres", "Codes physiotherapy visits", "Codes radiology reports for a diagnostic lab"],
  "call-audits": ["Scores calls for a home insurance helpline", "Audits debt collection calls for compliance", "Scores bank support calls in German"],
  "translation-new": ["Translates software screens for each release", "Translates hotel listings for a travel site", "Translates engineering manuals"],
  "clean-compute": ["Fine-tunes speech models at night", "Runs weather simulations for farmers", "Renders architecture walkthroughs"],
};
const GENERIC = ["Runs it for a small team", "Uses it across two offices", "Rolls it out company-wide"];

async function main() {
  db.open();
  E.wireMock(serial);
  if (!db.setting("setup", null)) { console.log("Set-up has not finished yet. Run the START file again first."); return; }
  let added = 0, n = 0;
  // first invoices Stripe refused (for example a missing billing address): add the address and charge again
  const bad = db.get("select count(*) n from customers where status = 'past_due' and card != 'fail'").n
    + db.get("select count(*) n from invoices i join customers c on c.id = i.customer_id where i.status = 'open' and c.card != 'fail'").n
    + (process.env.STRIPE_MODE === "sandbox" && !db.setting("addr_backfill", null) ? 1 : 0);
  if (bad) {
    console.log("Checking billing addresses and unpaid invoices...");
    const r = await serial(() => E.fixPayments((l) => console.log(l)));
    console.log(`Paid now: ${r.fixed}. Still refused: ${r.failed}.${r.firstError ? `\n${r.firstError}` : ""}\n`);
  }
  // on the public demo site (DEMO_PASSWORDS=1), every login uses the one demo password shown on the page
  if (process.env.DEMO_PASSWORDS === "1" || process.env.RENDER === "true") {
    const { hashPassword, checkPassword } = require("./lib/auth");
    let reset = 0;
    for (const u of db.all("select id, pass_hash from users")) if (!checkPassword(PW, u.pass_hash)) { db.run("update users set pass_hash = ? where id = ?", hashPassword(PW), u.id); reset++; }
    if (reset) console.log(`Demo password set on ${reset} logins.`);
  }
  // companies from the industry library that the demo needs (made once; the laptop sandbox has them already)
  const L = JSON.parse(fs.readFileSync(path.join(__dirname, "seed", "industries.json"), "utf8")).templates;
  for (const slug of [...new Set([...NEW, ...MOVERS].map((r) => r[0]))]) {
    if (db.get("select 1 from companies where slug = ?", slug)) continue;
    const t = L.find((x) => x.slug === slug);
    if (!t) continue;
    try {
      await serial(async () => {
        const cid = createCompany({ ...t, finance: { email: `finance@${slug}.example`, name: `${t.name} finance` } }, PW);
        await E.setupCompanyStripe(cid);
        const plans = E.plans(cid);
        for (const cu of t.customers) await E.addCustomer(cid, { ...cu, plan_id: plans.find((x) => x.key === cu.plan).id, password: PW }, "setup");
        await E.runDays(cid, 30);
      });
      console.log(`Added ${t.name}.`);
    } catch (e) { console.log(`Could not add ${t.name}: ${e.message}`); }
  }
  for (const [slug, planKey, name, email, country, lang, useCase, usage] of NEW) {
    const c = db.get("select id, name from companies where slug = ?", slug);
    if (!c) continue;
    const have = db.get("select id from customers where lower(email) = lower(?)", email);
    if (have) { db.run("update customers set lang = ?, use_case = coalesce(use_case, ?) where id = ?", lang, useCase, have.id); continue; }
    const p = db.get("select id from plans where company_id = ? and key = ?", c.id, planKey);
    if (!p) continue;
    process.stdout.write(`  ${name} (${c.name})... `);
    try {
      const daily = Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, Math.max(0.2, +(v / 15).toFixed(2))]));
      const cu = await serial(() => E.addCustomer(c.id, { name, email, country, plan_id: p.id, profile: { daily, seedDays: 15 }, card: "ok", password: PW }, "setup"));
      db.run("update customers set lang = ?, use_case = ? where id = ?", lang, useCase, cu.id);
      for (const [k, v] of Object.entries(usage)) await serial(() => E.seedUsage(cu.id, k, v));
      await serial(async () => {
        E.warnNow(cu.id);
        const s = E.snapshot(cu.id);
        if (s.decision.move && s.decision.move.kind === "cheaper" && !HEROES.includes(email)) await E.sendSuggestion(cu.id, "UnitIQ", true);
      });
      added++; console.log("done");
    } catch (e) { console.log(`skipped (${e.message.slice(0, 140)})`); }
  }
  // customers who already moved plan (each one on its own: one refusal does not stop the rest)
  for (const [slug, fromKey, toKey, name, email, country, lang, useCase, usage] of MOVERS) {
    const c = db.get("select id, name from companies where slug = ?", slug);
    if (!c) continue;
    const from = db.get("select id, base_cents from plans where company_id = ? and key = ?", c.id, fromKey), to = db.get("select id, base_cents from plans where company_id = ? and key = ?", c.id, toKey);
    if (!from || !to) continue;
    let cu = db.get("select id, plan_id, pending, status from customers where lower(email) = lower(?)", email);
    if (cu && (cu.plan_id === to.id || cu.pending)) continue; // already moved
    const up = to.base_cents > from.base_cents;
    process.stdout.write(`  ${name} (${c.name}, ${up ? "upgrades" : "moves down"})... `);
    try {
      if (!cu) {
        const daily = Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, Math.max(0.2, +(v / 15).toFixed(2))]));
        const made = await serial(() => E.addCustomer(c.id, { name, email, country, plan_id: from.id, profile: { daily, seedDays: 15 }, card: "ok", password: PW }, "setup"));
        db.run("update customers set lang = ?, use_case = ? where id = ?", lang, useCase, made.id);
        for (const [k, v] of Object.entries(usage)) await serial(() => E.seedUsage(made.id, k, v));
        added++;
        cu = db.get("select id, status from customers where id = ?", made.id);
      }
      if (cu.status !== "active") { console.log("waiting: their first payment was refused"); continue; }
      await serial(async () => { E.warnNow(cu.id); if (up) await E.upgradeNow(cu.id, to.id, name); else await E.scheduleMove(cu.id, to.id, false, name, true); });
      console.log("done");
    } catch (e) { console.log(`skipped (${e.message.slice(0, 140)})`); }
  }
  // starting usage added by an earlier version: mark how many requests each record stands for
  for (const r of db.all("select u.id, u.quantity, i.recipe from usage_events u join customers c on c.id = u.customer_id join items i on i.id = u.item_id where u.ref is null and u.source = 'simulator' and c.profile like '%seedDays%' and u.ts = (select min(ts) from usage_events x where x.customer_id = u.customer_id)")) {
    const rec = JSON.parse(r.recipe || "{}"), jobs = rec.qty ? r.quantity / Math.max(0.1, rec.qty.mean) : r.quantity;
    db.run("update usage_events set ref = ? where id = ?", `seed:${Math.max(1, Math.round(jobs))}`, r.id);
  }
  // a use case for everyone else
  for (const r of db.all("select c.id, c.email, co.slug, co.industry, co.sells from customers c join companies co on co.id = c.company_id where c.use_case is null order by c.id")) {
    const k = (r.email.match(/^billing(\d)@/) || [])[1];
    const text = CASES[r.email.toLowerCase()] || (k && SLUG_CASES[r.slug] && SLUG_CASES[r.slug][Number(k) - 1]) || `${GENERIC[n++ % GENERIC.length]} (${(r.industry || r.sells || "").toLowerCase()})`;
    db.run("update customers set use_case = ? where id = ?", text, r.id);
  }
  const total = db.get("select count(*) n from customers c join users u on u.customer_id = c.id").n;
  console.log(`\n${added ? `Added ${added} customers. ` : ""}${total} customers can be opened on the phone.\n`);
}
main().then(() => setTimeout(() => process.exit(0), 300)).catch((e) => { console.error("\nCould not add the customers:", e.message, "\nRun the START file again to retry. Customers already added are kept.\n"); process.exit(1); });
