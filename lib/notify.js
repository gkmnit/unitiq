// Messages leave UnitIQ three ways:
//  1. Emails to customers. EMAIL_MODE=file (default) saves each one as a .eml file you can open in
//     Outlook or Mail, in data/mail/<company>/. EMAIL_MODE=smtp sends through any mail server:
//     Mailpit (free, open source, a test inbox on your computer), Gmail, Brevo's free plan.
//     EMAIL_MODE=resend uses Resend's API. EMAIL_MODE=off sends nothing.
//  2. Notices to the company's team, shown under the bell and on the Messages page.
//  3. Events to the company's own tools: a signed POST to the webhook address in Settings, and the
//     same events readable through the usage API key at /api/v1/events.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const db = require("./db");

const emailMode = () => (process.env.EMAIL_MODE || "file").toLowerCase();
const mailDir = () => process.env.MG_MAIL_DIR || path.join(__dirname, "..", "data", "mail");

function emailSettings() {
  const mode = emailMode();
  return {
    mode,
    from: process.env.EMAIL_FROM || "billing@example.com",
    ready: mode === "file" || mode === "off" || (mode === "resend" && !!process.env.RESEND_API_KEY && !!process.env.EMAIL_FROM) || (mode === "smtp" && !!process.env.SMTP_HOST),
    smtpHost: mode === "smtp" ? `${process.env.SMTP_HOST || ""}:${process.env.SMTP_PORT || 587}` : null,
    folder: mode === "file" ? mailDir() : null,
  };
}

function eml(from, to, subject, body, date) {
  return [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${new Date(date * 1000).toUTCString()}`, "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n");
}

// Called after the email row is stored. Never throws: a failed email is recorded, not fatal.
async function sendEmail(row, companySlug, companyName) {
  const s = emailSettings();
  let status;
  try {
    if (s.mode === "off") status = "Not sent (EMAIL_MODE=off)";
    else if (s.mode === "setup") status = "Demo history from set-up, not sent";
    else if (s.mode === "file") {
      const dir = path.join(mailDir(), companySlug || "platform");
      fs.mkdirSync(dir, { recursive: true });
      const name = `${String(row.id).padStart(6, "0")}-${row.to_email.replace(/[^a-z0-9.@-]/gi, "_")}.eml`;
      fs.writeFileSync(path.join(dir, name), eml(`${companyName} <${s.from}>`, row.to_email, row.subject, row.body, row.sim_at || Date.now() / 1000));
      status = `Saved as data/mail/${companySlug}/${name}`;
    } else if (s.mode === "resend") {
      if (!s.ready) status = "Not sent: add RESEND_API_KEY and EMAIL_FROM to .env";
      else {
        const r = await fetch("https://api.resend.com/emails", {
          method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: `${companyName} <${s.from}>`, to: [row.to_email], subject: row.subject, text: row.body }),
        });
        const j = await r.json().catch(() => ({}));
        status = r.ok ? `Sent by Resend (${j.id || "ok"})` : `Resend refused it: ${(j.message || r.status)}`.slice(0, 200);
      }
    } else if (s.mode === "smtp") {
      if (!process.env.SMTP_HOST) status = "Not sent: add SMTP_HOST to .env";
      else {
        const port = Number(process.env.SMTP_PORT || 587);
        await require("./smtp").send({ host: process.env.SMTP_HOST, port, secure: String(process.env.SMTP_SECURE || (port === 465)) === "true",
          user: process.env.SMTP_USER || "", pass: process.env.SMTP_PASS || "", from: s.from, to: row.to_email,
          data: eml(`${companyName} <${s.from}>`, row.to_email, row.subject, row.body, row.sim_at || Date.now() / 1000) });
        status = `Sent through ${process.env.SMTP_HOST}`;
      }
    } else status = `Not sent: unknown EMAIL_MODE ${s.mode}`;
  } catch (e) { status = `Not sent: ${e.message}`.slice(0, 200); }
  db.run("update inbox set email_status = ? where id = ?", status, row.id);
  return status;
}

// An event for the company's own tools. Stored first, so /api/v1/events always has it; then posted.
function emit(companyId, type, data, simAt) {
  if (!companyId) return null;
  const id = Number(db.run("insert into events_out(company_id, type, payload, sim_at) values(?,?,?,?)", companyId, type, JSON.stringify(data), simAt || null).lastInsertRowid);
  deliver(id).catch(() => {});
  return id;
}

function signature(secret, body, t) {
  return `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

async function deliver(eventId) {
  const ev = db.get("select * from events_out where id = ?", eventId);
  const c = db.get("select id, slug, name, webhook_url, webhook_secret from companies where id = ?", ev.company_id);
  if (!c || !c.webhook_url) { db.run("update events_out set status = ? where id = ?", "Stored. No webhook address set", eventId); return; }
  const body = JSON.stringify({ id: `evt_uiq_${ev.id}`, type: ev.type, created: Math.floor(Date.now() / 1000), test_clock_time: ev.sim_at, company: c.slug, data: JSON.parse(ev.payload) });
  const t = Math.floor(Date.now() / 1000);
  let status;
  try {
    const r = await fetch(c.webhook_url, { method: "POST", headers: { "Content-Type": "application/json", "UnitIQ-Signature": signature(c.webhook_secret || "", body, t) }, body, signal: AbortSignal.timeout(5000) });
    status = `Posted to ${c.webhook_url}: ${r.status}`;
  } catch (e) { status = `Could not reach ${c.webhook_url}: ${e.message}`.slice(0, 200); }
  db.run("update events_out set status = ? where id = ?", status, eventId);
}

function checkSignature(secret, body, header) {
  const m = /t=(\d+),v1=([a-f0-9]+)/.exec(header || "");
  if (!m) return false;
  const want = signature(secret, body, m[1]).split("v1=")[1];
  return want.length === m[2].length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(m[2]));
}

module.exports = { emailSettings, sendEmail, emit, deliver, checkSignature, signature };
