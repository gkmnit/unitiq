// Talks to Stripe. In "mock" mode the same calls go to a pretend Stripe that runs inside this
// app (lib/stripe/mock.js), so everything works without a Stripe account. In "sandbox" mode the
// calls go to the real Stripe API with your test key. Switch in the .env file.
const crypto = require("crypto");
const db = require("../db");

const MODE = () => (process.env.STRIPE_MODE || "mock").toLowerCase();
const BASE = () => process.env.STRIPE_API_BASE || "https://api.stripe.com";

function key() {
  const k = process.env.STRIPE_SECRET_KEY || "";
  if (!k) throw new Error("STRIPE_SECRET_KEY is missing in the .env file. Add your sandbox key, or set STRIPE_MODE=mock.");
  if (/^(sk|rk)_live/.test(k)) throw new Error("That is a live key. UnitIQ only accepts sandbox (test) keys.");
  return k;
}

// {a:{b:1}, items:[{price:"x"}]}  becomes  a[b]=1&items[0][price]=x
function encode(obj, prefix, out = []) {
  if (obj === undefined || obj === null) return out;
  if (Array.isArray(obj)) obj.forEach((v, i) => encode(v, `${prefix}[${i}]`, out));
  else if (typeof obj === "object") for (const [k, v] of Object.entries(obj)) encode(v, prefix ? `${prefix}[${k}]` : k, out);
  else out.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(obj))}`);
  return out;
}

async function call(companyId, method, path, params, why, idem) {
  const body = params ? encode(params).join("&") : "";
  const mode = MODE();
  let status, data;
  if (mode === "mock") {
    const mock = require("./mock");
    ({ status, body: data } = mock.handle(method, path, body));
  } else {
    const url = BASE() + path + (method === "GET" && body ? `?${body}` : "");
    const headers = { Authorization: `Bearer ${key()}` };
    if (process.env.STRIPE_API_VERSION) headers["Stripe-Version"] = process.env.STRIPE_API_VERSION;
    if (method !== "GET") { headers["Content-Type"] = "application/x-www-form-urlencoded"; headers["Idempotency-Key"] = idem || crypto.randomUUID(); }
    let res;
    try { res = await fetch(url, { method, headers, body: method === "GET" ? undefined : body }); }
    catch (e) { throw new Error(`Could not reach Stripe (${e.message}). Check the internet connection.`); }
    status = res.status;
    const text = await res.text();
    try { data = JSON.parse(text); } catch { data = { error: { message: text.slice(0, 300) } }; }
  }
  // repeated "is it ready?" checks are not logged unless they fail
  if (why !== null || status >= 400) db.run("insert into stripe_calls(company_id, mode, method, path, why, status, obj_id) values(?,?,?,?,?,?,?)",
    companyId || null, mode, method, path.split("?")[0], why || "", status, (data && data.id) || null);
  if (status >= 400) {
    const msg = (data && data.error && data.error.message) || `Stripe error ${status}`;
    const e = new Error(`Stripe said: ${msg}`);
    e.stripe = data && data.error; e.status = status;
    throw e;
  }
  return data;
}

const stripe = (companyId) => ({
  get: (p, q, why) => call(companyId, "GET", p, q, why),
  post: (p, b, why, idem) => call(companyId, "POST", p, b, why, idem),
});

// Webhook signature check, the same way Stripe's own libraries do it.
function verifySignature(raw, header, secret, toleranceSec = 600) {
  if (!header || !secret) return false;
  const items = String(header).split(",").map((s) => s.trim());
  const t = (items.find((s) => s.startsWith("t=")) || "").slice(2);
  const sigs = items.filter((s) => s.startsWith("v1=")).map((s) => s.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const want = crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return sigs.some((s) => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
}
function sign(raw, secret) {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
}

module.exports = { stripe, encode, verifySignature, sign, MODE };
