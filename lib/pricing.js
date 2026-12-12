// The arithmetic UnitIQ decides with. No AI model is involved anywhere: every figure here
// can be checked with a calculator.

// ---------- cost of one usage event ----------
// resources: { stt_minutes: 1.2, text_in_tokens: 900, image_out_tokens: 1500, lipsync_seconds: 60, ... }
// rates: rows from the rate card, each "cents per <per> units" for a kind and tier (standard/economy).
function costOf(resources, tier, rates) {
  let cents = 0; const parts = []; const missing = [];
  for (const [kind, qty] of Object.entries(resources || {})) {
    const q = Number(qty) || 0;
    if (!q) continue;
    const r = rates.find((x) => x.kind === kind && x.tier === tier) || rates.find((x) => x.kind === kind && x.tier === "standard");
    if (!r) { missing.push(kind); continue; }
    const c = (q / (r.per || 1)) * r.cents;
    cents += c; parts.push({ kind, label: r.label, qty: q, cents: c });
  }
  return { cents, parts, missing };
}

// ---------- what a plan charges ----------
// items: [{item_id, included, unit_cents}], qty: {item_id: quantity}
function planBill(plan, items, qty) {
  let c = plan.base_cents || 0;
  const lines = [{ label: `${plan.name} plan`, cents: plan.base_cents || 0 }];
  for (const pi of items) {
    const q = qty[pi.item_id] || 0;
    const over = Math.max(0, q - (pi.included || 0));
    const amt = over * pi.unit_cents;
    c += amt;
    lines.push({ item_id: pi.item_id, label: pi.item_name || "usage", qty: q, included: pi.included || 0, over, unit_cents: pi.unit_cents, cents: amt });
  }
  return { cents: Math.round(c), lines };
}

// Pace: used so far, scaled to the whole billing period.
function projected(used, start, end, now) {
  if (!start || !end) return used;
  const span = Math.max(1, end - start), done = Math.min(span, Math.max(86400, now - start));
  return used * (span / done);
}

// ---------- the decision for one customer ----------
// snap: { plan, planItems, open plans with items, qty, projQty, bill, projBill, cost, projCost, status, pending, card }
function decide(snap, company, plans) {
  const target = company.target_margin;
  const minSave = company.min_saving_cents || 100;
  const margin = snap.projBill > 0 ? Math.round(((snap.projBill - snap.projCost) / snap.projBill) * 100) : null;
  const out = { margin, status: "Healthy", tone: "", reason: "", move: null };
  if (snap.status === "held" || snap.status === "past_due") { out.status = "Payment failed"; out.tone = "rd"; out.reason = "The last charge failed. A grace credit keeps their work running while they update the card."; return out; }
  if (snap.pending) { out.status = "Moving"; out.tone = "gr"; out.reason = `Moves to ${snap.pending.planName} on ${day(snap.pending.at)}.`; return out; }
  // cheapest open plan for this customer's pace
  let best = null;
  for (const p of plans) {
    if (!p.open || p.id === snap.plan.id) continue;
    const b = planBill(p, p.items, snap.projQty).cents;
    if (!best || b < best.cents) best = { plan: p, cents: b };
  }
  if (!snap.plan.open && snap.projCost > snap.projBill) {
    const to = best ? best.plan : null;
    out.status = "Losing money"; out.tone = "rd";
    out.reason = `At this pace it loses ${money(snap.projCost - snap.projBill)} by the end of the period. ${snap.plan.name} no longer covers the cost to serve.`;
    if (to) out.move = { kind: "retire", plan_id: to.id, planName: to.name, coupon: true, text: `Move to ${to.name} at renewal, 30% off for 12 months` };
    return out;
  }
  const hasUsage = Object.values(snap.projQty).some((v) => v > 0);
  if (best && hasUsage && snap.projBill - best.cents >= minSave) {
    out.status = "Save them money"; out.tone = "gr";
    out.reason = `${best.plan.name} would cost ${money(best.cents)} instead of ${money(snap.projBill)} at this pace.`;
    out.move = { kind: "cheaper", plan_id: best.plan.id, planName: best.plan.name, saves: snap.projBill - best.cents, text: `Move to ${best.plan.name}, saves ${money(snap.projBill - best.cents)}` };
    return out;
  }
  if (snap.projCost > snap.projBill && snap.projBill > 0) { out.status = "Losing money"; out.tone = "rd"; out.reason = `Cost to serve ${money(snap.projCost)} is above the bill of ${money(snap.projBill)}. Check the unit price.`; return out; }
  if (margin !== null && margin < target - 20) { out.status = "Low profit"; out.tone = "rd"; out.reason = `${margin}% profit against a ${target}% target.`; return out; }
  // closest included allowance
  let top = null;
  for (const pi of snap.planItems) if (pi.included > 0) { const pct = Math.round(((snap.qty[pi.item_id] || 0) / pi.included) * 100); if (!top || pct > top.pct) top = { pct, pi }; }
  if (top && top.pct >= 75) { out.status = top.pct >= 100 ? "Past included" : `${top.pct >= 90 ? 90 : 75}% used`; out.tone = "am"; out.reason = `${fmt(snap.qty[top.pi.item_id] || 0)} of ${fmt(top.pi.included)} included ${pl(top.pi.item_unit)} used.`; }
  return out;
}

// ---------- Price a unit ----------
// events: this item's usage events over a window (successful and failed), each with cost_cents,
// quantity, success, resources. Returns the real cost of one good unit and the prices that keep
// the target margin after card fees.
function priceUnit({ item, events, company, plans, rates, avgChargeCents, monthlyByCustomer }) {
  const good = events.filter((e) => e.success);
  const units = good.reduce((a, e) => a + e.quantity, 0);
  const attempts = events.length;
  if (!units) return { item, empty: true };
  const totalCost = events.reduce((a, e) => a + e.cost_cents, 0);
  const goodCost = good.reduce((a, e) => a + e.cost_cents, 0);
  const failLoad = goodCost > 0 ? totalCost / goodCost : 1; // failed attempts spread over good units
  const perUnit = good.map((e) => (e.cost_cents / e.quantity) * failLoad).sort((a, b) => a - b);
  const pct = (p) => perUnit[Math.min(perUnit.length - 1, Math.floor(p * (perUnit.length - 1)))];
  const avg = totalCost / units;
  // which resources drive the cost
  const byKind = {};
  for (const e of events) {
    const r = typeof e.resources === "string" ? JSON.parse(e.resources) : e.resources;
    const c = costOf(r, e.tier, rates);
    for (const p of c.parts) { byKind[p.kind] = byKind[p.kind] || { kind: p.kind, label: p.label, cents: 0 }; byKind[p.kind].cents += p.cents; }
  }
  const drivers = Object.values(byKind).map((d) => ({ ...d, perUnit: d.cents / units, share: d.cents / Math.max(1e-9, totalCost) })).sort((a, b) => b.cents - a.cents);
  const target = company.target_margin / 100;
  const feeShare = (company.fee_pct + (company.fee_fixed_cents / Math.max(company.min_charge_cents, avgChargeCents || 2000)) * 100) / 100;
  const keep = 1 - target - feeShare;
  const priceFor = (cost) => (keep > 0.02 ? nice(cost / keep) : null);
  const rec = priceFor(avg), safe = priceFor(pct(0.9));
  // charge threshold: the smallest charge where card fees stay under the allowed share
  const maxShare = company.max_fee_share / 100, pctFee = company.fee_pct / 100;
  let threshold = company.min_charge_cents;
  if (company.fee_fixed_cents > 0 && maxShare > pctFee) threshold = Math.max(threshold, company.fee_fixed_cents / (maxShare - pctFee));
  threshold = Math.ceil(threshold / 100) * 100;
  const packUnits = rec ? niceCount(threshold / rec) : null;
  const pack = packUnits ? { units: packUnits, cents: Math.round(nice(packUnits * rec * 0.95)) } : null;
  // a plan for heavy users: the median monthly use of the top quarter
  const months = (monthlyByCustomer || []).filter((x) => x > 0).sort((a, b) => a - b);
  let plan = null;
  if (rec && months.length >= 2) {
    const top = months.slice(Math.floor(months.length * 0.75));
    const q = niceCount(top[Math.floor(top.length / 2)]);
    if (q >= 2) { const price = Math.round(nice(q * rec * 0.8)); plan = { included: q, cents: price, breakEven: Math.ceil(price / rec) }; }
  }
  const current = plans.map((p) => {
    const pi = p.items.find((x) => x.item_id === item.id);
    if (!pi) return null;
    const m = pi.unit_cents > 0 ? Math.round((1 - avg / pi.unit_cents - feeShare) * 100) : null;
    return { plan_id: p.id, plan: p.name, open: !!p.open, unit_cents: pi.unit_cents, included: pi.included, margin: m };
  }).filter(Boolean);
  return {
    item, units, attempts, failRate: attempts ? (attempts - good.length) / attempts : 0,
    avgCost: avg, p50: pct(0.5), p90: pct(0.9), spread: pct(0.5) > 0 ? pct(0.9) / pct(0.5) : 1,
    drivers, feeShare, target, rec, safe, threshold, pack, plan, current,
  };
}

// ---------- rounding to prices people expect ----------
function nice(c) {
  if (!(c > 0)) return 0;
  const step = c < 1 ? 0.05 : c < 10 ? 0.5 : c < 100 ? 1 : c < 1000 ? 5 : c < 10000 ? 50 : 100;
  return Math.ceil(c / step - 1e-9) * step;
}
function niceCount(n) {
  if (!(n > 0)) return 0;
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000, 100000];
  return steps.find((s) => s >= n) || Math.ceil(n / 100000) * 100000;
}

const pl = (w) => (/(s|x|z|ch|sh)$/.test(w) ? w + "es" : w + "s");
const money = (c) => (c < 0 ? "-" : "") + "$" + (Math.abs(c) / 100).toFixed(2);
const cents = (c) => (Math.abs(c) < 100 ? `${(+c.toFixed(c < 1 ? 3 : 2)).toString()}¢` : money(c));
const fmt = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 1 });
const day = (t) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

module.exports = { pl, costOf, planBill, projected, decide, priceUnit, nice, niceCount, money, cents, fmt, day };
