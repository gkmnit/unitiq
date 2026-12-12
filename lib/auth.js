// Logins. Passwords are stored only as scrypt hashes; sessions are random IDs in a cookie.
const crypto = require("crypto");
const db = require("./db");

const DAY = 86400;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 32);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}
function checkPassword(pw, stored) {
  const [alg, salt, key] = String(stored || "").split("$");
  if (alg !== "scrypt" || !salt || !key) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, "hex"), 32);
  const want = Buffer.from(key, "hex");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function createUser({ email, name, password, role, company_id = null, customer_id = null }) {
  email = String(email).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error(`"${email}" is not an email address`);
  if (String(password || "").length < 8) throw new Error("Passwords need at least 8 characters");
  const existing = db.get("select id from users where email = ?", email);
  if (existing) {
    db.run("update users set name = ?, pass_hash = ?, role = ?, company_id = ?, customer_id = ? where id = ?", name || email, hashPassword(password), role, company_id, customer_id, existing.id);
    return existing.id;
  }
  return Number(db.run("insert into users(email, name, pass_hash, role, company_id, customer_id) values(?,?,?,?,?,?)", email, name || email, hashPassword(password), role, company_id, customer_id).lastInsertRowid);
}

// Slows down guessing: at most 10 wrong tries per email per 15 minutes.
const tries = new Map();
function login(email, password) {
  email = String(email || "").trim().toLowerCase();
  const t = tries.get(email) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 15 * 60 * 1000) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) throw new Error("Too many tries. Wait 15 minutes and try again.");
  const u = db.get("select * from users where email = ?", email);
  if (!u || !checkPassword(password, u.pass_hash)) { t.n++; tries.set(email, t); throw new Error("Email or password is wrong"); }
  tries.delete(email);
  const sid = crypto.randomBytes(24).toString("hex");
  db.run("delete from sessions where expires < ?", Math.floor(Date.now() / 1000));
  db.run("insert into sessions(id, user_id, expires) values(?,?,?)", sid, u.id, Math.floor(Date.now() / 1000) + 7 * DAY);
  return { sid, user: publicUser(u) };
}
function logout(sid) { if (sid) db.run("delete from sessions where id = ?", sid); }

function userFromRequest(req) {
  const sid = cookies(req).uiq_sid;
  if (!sid) return null;
  const s = db.get("select * from sessions where id = ? and expires > ?", sid, Math.floor(Date.now() / 1000));
  if (!s) return null;
  const u = db.get("select * from users where id = ?", s.user_id);
  return u ? { ...publicUser(u), sid } : null;
}
function publicUser(u) { return { id: u.id, email: u.email, name: u.name, role: u.role, company_id: u.company_id, customer_id: u.customer_id }; }

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const sessionCookie = (sid) => `uiq_sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * DAY}`;
const clearCookie = () => "uiq_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";

// API keys let a company's own app send usage. Only a hash is stored.
function newApiKey(companyId) {
  const key = "uiq_test_" + crypto.randomBytes(18).toString("hex");
  db.run("update api_keys set revoked = 1 where company_id = ?", companyId);
  db.run("insert into api_keys(company_id, prefix, hash) values(?,?,?)", companyId, key.slice(0, 14), sha(key));
  return key;
}
function companyFromApiKey(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  const row = db.get("select company_id from api_keys where hash = ? and revoked = 0", sha(m[1]));
  return row ? row.company_id : null;
}
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

// Who may see what: the admin sees everything, a company user sees their company,
// a customer sees only their own billing.
function canCompany(user, companyId) { return !!user && (user.role === "admin" || (user.role === "company" && user.company_id === Number(companyId))); }
function canCustomer(user, cust) {
  if (!user || !cust) return false;
  if (user.role === "admin") return true;
  if (user.role === "company") return user.company_id === cust.company_id;
  return user.role === "customer" && user.customer_id === cust.id;
}

module.exports = { hashPassword, checkPassword, createUser, login, logout, userFromRequest, sessionCookie, clearCookie, newApiKey, companyFromApiKey, canCompany, canCustomer };
