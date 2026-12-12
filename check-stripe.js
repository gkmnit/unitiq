// Checks the Stripe key in .env without changing anything in Stripe.  Run:  node check-stripe.js
require("./lib/env");
const mode = (process.env.STRIPE_MODE || "mock").toLowerCase();
const key = process.env.STRIPE_SECRET_KEY || "";
const base = process.env.STRIPE_API_BASE || "https://api.stripe.com";
(async () => {
  if (mode === "mock") { console.log("STRIPE_MODE is mock: the app uses its pretend Stripe. Nothing to check.\nTo use your sandbox, set STRIPE_MODE=sandbox and STRIPE_SECRET_KEY=sk_test_... in .env"); return; }
  if (/^(sk|rk)_live_/.test(key)) { console.log("That is a LIVE key. UnitIQ only works with test keys (sk_test_...). Remove it from .env."); process.exitCode = 2; return; }
  if (!/^(sk|rk)_test_/.test(key)) { console.log("STRIPE_SECRET_KEY in .env should start with sk_test_ (or rk_test_ for a restricted key)."); process.exitCode = 2; return; }
  try {
    const r = await fetch(`${base}/v1/billing/meters?limit=1`, { headers: { Authorization: `Bearer ${key}` } });
    const j = await r.json().catch(() => ({}));
    if (r.ok) console.log("Stripe accepted the key (test mode).");
    else { console.log(`Stripe said ${r.status}: ${(j.error && j.error.message) || "no message"}`); process.exitCode = r.status === 401 ? 2 : 1; }
  } catch (e) { console.log(`Could not reach Stripe: ${e.message}. Check the internet connection.`); process.exitCode = 1; }
})();
