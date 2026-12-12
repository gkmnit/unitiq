// Serves the pretend Stripe over HTTP, so the "sandbox" code path (real HTTP calls, the events
// list instead of in-app messages) can be tested without the internet.
//   MG_MOCK_FILE=/tmp/x.json node test/http-stripe.js 12111
const http = require("http");
const mock = require("../lib/stripe/mock");
const port = Number(process.argv[2] || 12111);
http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (!/^Bearer sk_test_/.test(req.headers.authorization || "")) { res.writeHead(401); return res.end(JSON.stringify({ error: { message: "Invalid API key" } })); }
    const r = mock.handle(req.method, req.url, body);
    res.writeHead(r.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(r.body));
  });
}).listen(port, () => console.log("pretend Stripe over HTTP on " + port));
