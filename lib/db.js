// The database. Everything about companies, customers, users and usage lives here, in
// data/unitiq.db, not in the code. It uses the SQLite engine that comes with Node.js.
const fs = require("fs");
const path = require("path");

// Node prints a notice that its SQLite module is new. Hide just that one notice.
const emit = process.emitWarning;
process.emitWarning = function (w, ...rest) {
  if (String((w && w.message) || w).includes("SQLite")) return;
  return emit.call(process, w, ...rest);
};
let DatabaseSync;
try { ({ DatabaseSync } = require("node:sqlite")); } catch {
  console.error("\nThis app needs Node.js version 22.13 or newer. Download the LTS version from https://nodejs.org and try again.\n");
  process.exit(1);
}

require("./env");
// Practice mode (pretend Stripe) and real Stripe keep separate databases, so switching never mixes them.
const DEFAULT_DB = (process.env.STRIPE_MODE || "mock").toLowerCase() === "sandbox" ? "stripe-sandbox.db" : "unitiq.db";
const FILE = process.env.MG_DB || path.join(__dirname, "..", "data", DEFAULT_DB);

const SCHEMA = `
create table if not exists platform (key text primary key, value text);
create table if not exists companies (
  id integer primary key, slug text unique not null, name text not null, sells text, unit_label text,
  currency text default 'usd', target_margin integer default 60, notice_days integer default 30,
  suggest_mode text default 'ask', min_saving_cents integer default 100,
  fee_pct real default 2.9, fee_fixed_cents real default 30, min_charge_cents integer default 50, max_fee_share real default 6,
  paused integer default 0, sim_time integer, stripe text default '{}',
  fee_rate real, fee_floor_cents integer, fee_cap_cents integer, rules text default '{}', simulate integer default 1, created_at text default (datetime('now')));
create table if not exists plans (
  id integer primary key, company_id integer not null, key text not null, name text not null,
  base_cents integer not null default 0, open integer default 1, sort integer default 0, note text,
  stripe_base_price text, unique(company_id, key));
create table if not exists items (
  id integer primary key, company_id integer not null, key text not null, name text not null, unit text not null,
  description text, recipe text default '{}', stripe_meter text, event_name text, unique(company_id, key));
create table if not exists notices (
  id integer primary key, company_id integer, customer_id integer, kind text, title text, body text, link text,
  sim_at integer, at text default (datetime('now')), read_at text);
create table if not exists events_out (
  id integer primary key, company_id integer, type text, payload text, sim_at integer, status text, at text default (datetime('now')));
create table if not exists hook_received (
  id integer primary key, company_id integer, body text, signature_ok integer, at text default (datetime('now')));
create table if not exists questions (
  id integer primary key, company_id integer, customer_id integer, period integer, line text, price_id text,
  amount_cents integer, text text, status text default 'open', reply text, credit_cents integer default 0,
  who text, asked_at integer, answered_at integer);
create table if not exists prices (
  stripe_id text primary key, plan_id integer, item_id integer, unit_cents real, included real);
create table if not exists plan_items (
  plan_id integer not null, item_id integer not null, included real default 0, unit_cents real not null,
  stripe_price text, primary key (plan_id, item_id));
create table if not exists rate_card (
  id integer primary key, company_id integer not null, kind text not null, tier text default 'standard',
  label text, provider text, unit_label text, per real default 1, cents real not null, note text,
  unique(company_id, kind, tier));
create table if not exists customers (
  id integer primary key, company_id integer not null, name text not null, email text not null, country text,
  plan_id integer, stripe_customer text, stripe_subscription text, stripe_clock text,
  profile text default '{}', card text default 'ok', economy integer default 0, pref_tell integer default 1, pref_auto integer default 0,
  status text default 'active', pending text, warned text default '[]', suggested text,
  period_start integer, period_end integer, alerts_period integer, cap_cents integer, grace_for text,
  price_ids text default '{}', created_at text default (datetime('now')));
create index if not exists cust_company on customers(company_id);
create table if not exists usage_events (
  id integer primary key, company_id integer not null, customer_id integer not null, item_id integer not null,
  ts integer not null, quantity real not null, resources text not null, cost_cents real not null,
  success integer default 1, tier text default 'standard', source text default 'api', ref text, meter_sent integer default 0);
create index if not exists usage_cust on usage_events(customer_id, ts);
create index if not exists usage_company on usage_events(company_id, ts);
create table if not exists actions (
  id integer primary key, company_id integer, customer_id integer, at text default (datetime('now')), who text, what text,
  stripe_id text, undo text, undone_at text, saved_cents integer default 0, sim_at integer);
create table if not exists packs (
  session_id text primary key, company_id integer, customer_id integer, paid_cents integer, credit_cents integer, done integer default 0, at text default (datetime('now')));
create table if not exists inbox (
  id integer primary key, company_id integer, customer_id integer, to_email text, at text default (datetime('now')), subject text, body text, sim_at integer);
create table if not exists stripe_calls (
  id integer primary key, company_id integer, at text default (datetime('now')), mode text, method text, path text, why text, status integer, obj_id text);
create table if not exists stripe_events (
  id text primary key, company_id integer, at text default (datetime('now')), type text, via text, result text);
create table if not exists users (
  id integer primary key, email text unique not null, name text, pass_hash text not null, role text not null,
  company_id integer, customer_id integer, created_at text default (datetime('now')));
create table if not exists sessions (id text primary key, user_id integer not null, expires integer not null);
create table if not exists api_keys (id integer primary key, company_id integer not null, prefix text, hash text not null, created_at text default (datetime('now')), revoked integer default 0);
create table if not exists provider_checks (
  id integer primary key, company_id integer not null, at text default (datetime('now')), kind text, tier text,
  period_label text, invoice_cents real, our_cents real, used real, new_rate real);
create table if not exists invoices (
  stripe_id text primary key, company_id integer, customer_id integer, number text, status text, billing_reason text,
  subtotal integer, total integer, credits integer default 0, discount integer default 0, created integer,
  period_start integer, period_end integer, lines text, url text);
create index if not exists inv_company on invoices(company_id, created);
create table if not exists signups (
  session_id text primary key, company_id integer, plan_id integer, customer_id integer, email text, name text, pass_hash text,
  done integer default 0, at text default (datetime('now')));
create table if not exists fee_invoices (
  id integer primary key, company_id integer not null, period_label text, billed_cents integer, fee_cents integer,
  stripe_invoice text, status text, url text, at text default (datetime('now')));
`;

let db = null;
function open() {
  if (db) return db;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  // the app was renamed: a practice database saved under the earlier file name keeps working
  const OLD = path.join(path.dirname(FILE), ["mar", "gin", "guard.db"].join(""));
  if (!process.env.MG_DB && !fs.existsSync(FILE) && path.basename(FILE) === "unitiq.db" && fs.existsSync(OLD))
    for (const x of ["", "-wal", "-shm"]) if (fs.existsSync(OLD + x)) fs.renameSync(OLD + x, FILE + x);
  db = new DatabaseSync(FILE);
  db.exec("pragma journal_mode = wal; pragma foreign_keys = off; pragma busy_timeout = 3000;");
  db.exec(SCHEMA);
  // columns added after the first version: add them to an older database
  for (const [t, col, def] of [["companies", "simulate", "integer default 1"], ["companies", "industry", "text"], ["companies", "idea", "text"], ["companies", "template", "text"], ["actions", "notice_days", "integer"], ["inbox", "sim_at", "integer"], ["inbox", "meta", "text"], ["customers", "lang", "text"], ["customers", "use_case", "text"], ["actions", "sim_at", "integer"], ["actions", "saves", "integer"], ["inbox", "email_status", "text"], ["inbox", "read_at", "text"], ["companies", "webhook_url", "text"], ["companies", "webhook_secret", "text"], ["customers", "price_ids", "text default '{}'"]])
    if (!db.prepare(`pragma table_info(${t})`).all().some((r) => r.name === col)) db.exec(`alter table ${t} add column ${col} ${def}`);
  rename(db);
  return db;
}

// Once per database: text saved before the app was called UnitIQ is rewritten with the new name.
function rename(d) {
  if (d.prepare("select 1 from platform where key = 'renamed_unitiq'").get()) return;
  const oldName = ["Mar", "gin ", "Gu", "ard"].join(""), oldMail = ["admin@", "margin", "guard.local"].join("");
  const cols = { actions: ["who", "what"], notices: ["title", "body"], inbox: ["subject", "body"], questions: ["reply", "who"], stripe_calls: ["why"], events_out: ["payload"], users: ["name"] };
  d.exec("begin");
  for (const [t, cs] of Object.entries(cols)) for (const c of cs) d.prepare(`update ${t} set ${c} = replace(${c}, ?, 'UnitIQ') where ${c} like ?`).run(oldName, `%${oldName}%`);
  d.prepare("update users set email = 'admin@unitiq.local' where email = ?").run(oldMail);
  d.prepare("insert or replace into platform(key, value) values('renamed_unitiq', 'true')").run();
  d.exec("commit");
}

const all = (sql, ...p) => open().prepare(sql).all(...p);
const get = (sql, ...p) => open().prepare(sql).get(...p);
const run = (sql, ...p) => open().prepare(sql).run(...p);
function tx(fn) {
  open().exec("begin");
  try { const r = fn(); open().exec("commit"); return r; } catch (e) { open().exec("rollback"); throw e; }
}
const J = (s, d) => { try { return s == null || s === "" ? d : JSON.parse(s); } catch { return d; } };

function setting(key, fallback) { const r = get("select value from platform where key = ?", key); return r ? J(r.value, fallback) : fallback; }
function setSetting(key, value) { run("insert into platform(key, value) values(?, ?) on conflict(key) do update set value = excluded.value", key, JSON.stringify(value)); }

function close() { if (db) { db.close(); db = null; } }

module.exports = { open, all, get, run, tx, J, setting, setSetting, close, FILE };
