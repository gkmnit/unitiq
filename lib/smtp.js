// A small SMTP sender with no packages: works with Mailpit (free, open source, a test inbox on your
// own computer), Gmail (with an app password), Brevo's free plan or any other mail server.
const net = require("net");
const tls = require("tls");

function send({ host, port, secure, user, pass, from, to, data, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    let sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = "", step = 0, done = false, upgraded = !!secure;
    const fail = (m) => { if (!done) { done = true; try { sock.end(); } catch {} reject(new Error(m)); } };
    const timer = setTimeout(() => fail(`No answer from ${host}:${port}`), timeoutMs);
    const write = (l) => sock.write(l + "\r\n");
    const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
    let caps = "";
    const queue = [];
    function next(code, text) {
      const want = queue.shift();
      if (!want) return;
      if (!want.ok.includes(code)) return fail(`Mail server said ${code} ${text.trim().split("\n").pop()}`);
      want.then(text);
    }
    function expect(ok, then) { queue.push({ ok, then }); }
    function ehlo() { write(`EHLO UnitIQ`); expect([250], (t) => { caps = t; afterEhlo(); }); }
    function afterEhlo() {
      if (!upgraded && /STARTTLS/i.test(caps)) {
        write("STARTTLS");
        return expect([220], () => {
          sock.removeAllListeners("data");
          sock = tls.connect({ socket: sock, servername: host }, () => { upgraded = true; ehlo(); });
          sock.on("data", onData); sock.on("error", (e) => fail(e.message));
        });
      }
      if (user) {
        write("AUTH LOGIN");
        expect([334], () => { write(b64(user)); expect([334], () => { write(b64(pass || "")); expect([235], mail); }); });
      } else mail();
    }
    function mail() {
      write(`MAIL FROM:<${from}>`);
      expect([250], () => { write(`RCPT TO:<${to}>`); expect([250, 251], () => { write("DATA"); expect([354], () => {
        sock.write(data.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..") + "\r\n.\r\n");
        expect([250], () => { write("QUIT"); done = true; clearTimeout(timer); resolve("ok"); sock.end(); });
      }); }); });
    }
    function onData(d) {
      buf += d.toString("utf8");
      let m;
      // a reply ends with a line "NNN text" (a space after the code)
      while ((m = /^(\d{3}) .*\r?\n/m.exec(buf))) {
        const end = m.index + m[0].length, all = buf.slice(0, end);
        buf = buf.slice(end);
        next(Number(m[1]), all);
      }
    }
    sock.on("data", onData);
    sock.on("error", (e) => fail(e.message));
    expect([220], ehlo);
  });
}
module.exports = { send };
