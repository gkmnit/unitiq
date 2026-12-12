// Adding a company: its items (what it bills for), its cost rate card, its plans and its finance login.
const db = require("./db");
const auth = require("./auth");
const { pl } = require("./pricing");

function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "company"; }

function createCompany(def, financePassword) {
  const slug = def.slug || slugify(def.name);
  if (db.get("select id from companies where slug = ?", slug)) throw new Error(`A company called ${slug} already exists`);
  const today = Math.floor(Date.now() / 1000 / 86400) * 86400;
  return db.tx(() => {
    const cid = Number(db.run(`insert into companies(slug, name, sells, unit_label, target_margin, notice_days, suggest_mode, min_saving_cents, fee_pct, fee_fixed_cents, min_charge_cents, max_fee_share, sim_time, simulate)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, slug, def.name, def.sells || "", def.unit_label || "units", def.target_margin ?? 60, def.notice_days ?? 30, def.suggest_mode || "ask",
      def.min_saving_cents ?? 100, def.fee_pct ?? 2.9, def.fee_fixed_cents ?? 30, def.min_charge_cents ?? 50, def.max_fee_share ?? 6, def.sim_time || today, def.simulate === false ? 0 : 1).lastInsertRowid);
    db.run("update companies set industry = ?, idea = ?, template = ? where id = ?", def.industry || null, def.idea || null, def.template || null, cid);
    const itemIds = {};
    for (const it of def.items || []) {
      itemIds[it.key] = Number(db.run("insert into items(company_id, key, name, unit, description, recipe) values(?,?,?,?,?,?)", cid, it.key, it.name, it.unit, it.description || "", JSON.stringify(it.recipe || {})).lastInsertRowid);
    }
    for (const r of def.rates || []) {
      db.run("insert into rate_card(company_id, kind, tier, label, provider, unit_label, per, cents, note) values(?,?,?,?,?,?,?,?,?)", cid, r.kind, r.tier || "standard", r.label, r.provider || "", r.unit_label || "units", r.per || 1, r.cents, r.note || "Example rate. Replace it with your provider's price or your invoice.");
    }
    (def.plans || []).forEach((p, i) => {
      const pid = Number(db.run("insert into plans(company_id, key, name, base_cents, open, sort, note) values(?,?,?,?,?,?,?)", cid, p.key || slugify(p.name), p.name, p.base_cents || 0, p.open === false ? 0 : 1, i, p.note || null).lastInsertRowid);
      for (const [key, v] of Object.entries(p.items || {})) {
        if (!itemIds[key]) throw new Error(`Plan ${p.name} uses unknown item ${key}`);
        db.run("insert into plan_items(plan_id, item_id, included, unit_cents) values(?,?,?,?)", pid, itemIds[key], v.included || 0, v.unit_cents);
      }
    });
    if (def.finance && def.finance.email && financePassword) auth.createUser({ email: def.finance.email, name: def.finance.name || `${def.name} finance`, password: financePassword, role: "company", company_id: cid });
    return cid;
  });
}

// A simple company from the admin form: one item, one plan, one cost line.
function companyFromForm(b) {
  const unit = String(b.unit || "unit").trim().toLowerCase();
  const key = slugify(unit).replace(/-/g, "_");
  return {
    name: String(b.name || "").trim(), industry: String(b.industry || "").trim() || null, sells: b.sells || "", unit_label: pl(unit),
    simulate: !!b.simulate, fee_pct: Number(b.fee_pct ?? 2.9), fee_fixed_cents: Number(b.fee_fixed_cents ?? 30), target_margin: Number(b.target_margin || 60),
    finance: { email: b.finance_email, name: `${b.name} finance` },
    items: [{ key, name: `${unit[0].toUpperCase()}${pl(unit).slice(1)}`, unit, recipe: { resources: { [b.cost_kind || "ai_cost"]: { mean: 1, spread: 0.3 } } } }],
    rates: [{ kind: b.cost_kind || "ai_cost", tier: "standard", label: b.cost_label || `AI cost per ${unit}`, provider: "Set from your provider invoice", unit_label: pl(unit), per: 1, cents: Number(b.cost_cents || 1) }],
    plans: [{ key: "standard", name: b.plan_name || "Standard", base_cents: Math.round(Number(b.base_dollars || 0) * 100), items: { [key]: { included: Number(b.included || 0), unit_cents: Number(b.unit_cents || 1) } } }],
  };
}

module.exports = { createCompany, companyFromForm, slugify };
