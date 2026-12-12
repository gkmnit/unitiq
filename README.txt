UNITIQ
============

New here? Read START HERE.txt first: it is the short, simple version of this file.

UnitIQ sits between any usage-priced company and Stripe. Each time a customer uses the
product, it works out what that piece of work cost (AI tokens, audio minutes, GPU seconds, a
person's time), tells Stripe what to bill, and then decides what to warn, credit, suggest or
change, under rules it cannot break. It never uses an AI model to decide anything about money.

The demo starts with eight companies, each shown as industry first, then company name:
  AI writing (Draftloom), Voice notes (Voxa), Photo editing (Retouchly), Video dubbing (Dubline),
  Medical coding (Chartright), Call quality audits (Scorecall), Translation (Wordbank Translate)
  and GPU compute (Greenhour Compute).
The Industry library (admin home) has 39 more, covering the usage-priced ideas in the organisers'
Problems to Build lists. "Try it" creates any of them in Stripe with three customers and plays
30 days, in a few seconds.


1. ONE-TIME: INSTALL NODE.JS
----------------------------
UnitIQ runs on Node.js and needs nothing else (no "npm install").

  a. Open PowerShell (Start menu, type PowerShell) and type:   node -v
  b. If you see v22.13 or higher, you are done.
  c. If not, go to https://nodejs.org, download the "LTS" version, install it with the
     default options, close PowerShell and open it again.


2. ONE-TIME: SET UP
-------------------
Double-click SETUP.cmd in this folder. It asks three things:

  - your admin email (press Enter for admin@unitiq.local)
  - your admin password (press Enter for Password@123)
  - one password for all the demo company and customer logins (press Enter for Password@123)

It then creates the database, loads the demo companies, sets them up in the pretend Stripe and
plays 45 days of usage. It takes a few seconds. At the end it prints every login.

To start again from scratch later, double-click SETUP.cmd again and type yes.


3. EVERY TIME: START
--------------------
Double-click START.cmd. A black window opens and your browser opens at http://localhost:4242
Keep the black window open while you use the app. To stop, close it (or press Ctrl+C in it).

On your phone: connect it to the same Wi-Fi, then open the "On a phone" address the black
window shows (something like http://192.168.1.23:4242). The first time, Windows may ask whether
to allow Node.js on the network: choose Allow (private networks).


4. LOGINS
---------
  You, the UnitIQ admin:  admin@unitiq.local  /  Password@123
                                (unless you typed something else in set-up)
                                You see every company, add companies and bill your fee.

  Company finance teams:        finance@draftloom.example, finance@voxa.example,
                                finance@retouchly.example, finance@dubline.example,
                                finance@medical-coding.example, finance@call-audits.example,
                                finance@translation-new.example, finance@clean-compute.example
                                with the password Password@123 (unless you changed it).
                                Companies made from the library: finance@<name>.example with
                                the password you type when you click Try it.

  Customers:                    their own email, with Password@123. For example
                                ben@example.co.uk (Draftloom), okonkwo@example.com (Voxa),
                                hello@atelierrosa.example (Retouchly), maya@example.com (Dubline).
                                Admin > Logins lists every account.

  New customers can also sign up themselves at   http://localhost:4242/join/retouchly
  (or /join/draftloom, /join/voxa, /join/dubline). Pay with test card 4242 4242 4242 4242.


5. WHAT TO CLICK IN A DEMO
--------------------------
  - Admin home > Industry library > Try it on any idea from the organisers' list (for example
    Code review by the pull request). It is billing in Stripe a few seconds later.
  - Log in as maya@example.com. Under Next invoice, tap "Question this line". Log in as
    finance@dubline.example: the question shows on the home page and on Safety, with Credit it
    and Explain. If nobody answers before the period closes, UnitIQ credits it in full.
  - Safety > Rules it cannot break: each rule with what has happened under it so far.
  - Log in as admin. All companies shows billing, AI cost, profit and UnitIQ's fee.
  - Open Dubline. Maya Chen is told Studio is cheaper. Open her: AI cost is broken down into
    video lip-sync, human QA and new voice.
  - Run 7 days (top bar). Usage is costed, sent to Stripe, and the test clock moves on.
  - Pricing (Voxa): the real cost of one voice note, and the price that keeps 60% after card
    fees. "Use 34¢ on Pay as you go" creates the new price in Stripe for new sign-ups.
  - Costs (Dubline): enter a provider invoice; UnitIQ works out the rate you really pay.
  - Reconcile: every Stripe invoice next to UnitIQ's own figure.
  - Safety: the action log with Undo, the pause switch, Stripe's messages and every Stripe call.
  - Log in as a customer to see their billing page: usage bars, next invoice, plans at their
    pace, economy mode, a spending cap, and the Stripe customer portal.


5b. MESSAGES: WHAT GETS SENT, TO WHOM
------------------------------------
  Emails to customers   Every warning, notice, answer and credit. Right now (EMAIL_MODE=file)
                        each one is saved as a .eml file in data\mail\<company> that opens in
                        Outlook or Mail, and shows in the customer's Inbox on their billing page.
                        For real emails: sign up at resend.com, then in .env set
                            EMAIL_MODE=resend
                            RESEND_API_KEY=re_...
                            EMAIL_FROM=billing@your-domain.com   (a domain verified in Resend)
  Notices to the team   Questions, losing customers, failed cards, plan changes, credits, fees.
                        They appear under the bell at the top, with a pop-up when a new one lands.
  Customers' bell       Customers get the same bell and pop-up for their own emails.
  Events to any tool    Settings > Send events to your own tools: a webhook address (Zapier,
                        Slack workflow, CRM, your server), signed like Stripe's. "Use the
                        built-in test receiver" lets you see deliveries without any other tool.
                        The same events can be read with the API key: /api/v1/events and
                        /api/v1/messages.
  The Messages page     Every email, notice and event in one timeline, by the test clock date,
                        with whether it was saved, sent or delivered.

6. TOMORROW: SWITCH TO YOUR REAL STRIPE SANDBOX
-----------------------------------------------
Everything works today with a pretend Stripe built into the app. To use real Stripe test mode:

  a. Get a sandbox secret key: the organisers' sandbox, or your own free account at
     https://dashboard.stripe.com/register (test mode needs no business checks).
     In the Stripe Dashboard: Developers > API keys > Secret key. It starts with sk_test_
  b. In this folder, copy .env.example to a new file called .env (if you have not already),
     open .env in Notepad and set:
         STRIPE_MODE=sandbox
         STRIPE_SECRET_KEY=sk_test_...your key...
  To check the key before anything else: double-click CHECK-STRIPE.cmd. It only reads from
  Stripe and tells you whether the key works.
  c. Close the START window. Double-click SETUP.cmd and type yes. Set-up now creates real
     meters, prices, customers, subscriptions and test clocks in your sandbox. Stripe moves
     test clocks slowly, so 45 days of history takes several minutes. For a quicker start run
     this in PowerShell in this folder instead:   node setup.js --fresh --days 35
  d. Double-click START.cmd. Everything you do now shows in your Stripe Dashboard (test mode).

  Stripe's messages (webhooks): without anything extra, UnitIQ reads Stripe's event list
  every 15 seconds. For instant webhooks, install the Stripe CLI and run
      stripe listen --forward-to localhost:4242/webhook
  then put the whsec_... secret it prints into .env as STRIPE_WEBHOOK_SECRET and restart.

  Never put a live key (sk_live_) in .env. UnitIQ refuses to start with one.


7. WHERE THINGS ARE
-------------------
  data\unitiq.db      THE DATABASE: companies, plans, customers, usage, logins, logs.
                           Created by set-up. Nothing about customers is written in the code.
  data\mock-stripe.json    The pretend Stripe's own records (only in mock mode).
  seed\demo-data.json      The demo companies and customers that set-up copies into the
                           database. Edit it to change the demo, then run set-up again.
  .env                     Your settings: Stripe mode and key, port.

  server.js                The web server and every address the app answers.
  setup.js                 The set-up steps above.
  lib\engine.js            The rules: costing usage, telling Stripe, warnings, credits,
                           plan moves, pricing tools, reconciliation, fees.
  lib\pricing.js           The arithmetic: cost of a usage event, what a plan charges,
                           the decision for each customer, and "Price a unit".
  lib\stripe\client.js     Talks to Stripe (or the pretend one).
  lib\stripe\mock.js       The pretend Stripe.
  lib\db.js, lib\auth.js   The database and the logins (passwords stored as scrypt hashes).
  public\                  The screens: index.html, app.js, style.css.
  test\run.js              An automatic check of 68 things. Run:  node test\run.js
  CLAUDE.md                Notes for Claude Code if you keep building with it.


8. SENDING USAGE FROM A REAL APP
--------------------------------
Each company has an API key (Settings > Send usage from your own app). The company's app sends
one request per piece of work:

  POST http://localhost:4242/api/v1/usage
  Authorization: Bearer uiq_test_...
  {"customer":"maya@example.com","item":"finished_minute","quantity":6,
   "resources":{"stt_minutes":6,"text_in_tokens":2400,"text_out_tokens":3000,
                "tts_chars":5400,"lipsync_seconds":360,"review_minutes":18}}

UnitIQ answers with the cost, and the usage goes to Stripe. If the customer set a
spending cap and reached it, the answer says cap_reached and nothing is billed.


IF SOMETHING GOES WRONG
-----------------------
  "node is not recognized"      Install Node.js (step 1), then open a new window.
  "Port 4242 is busy"           UnitIQ is already running in another window.
  "The database is empty"       Run SETUP.cmd first.
  "needs Node.js 22.13"         Install the current LTS from nodejs.org.
  Stripe errors in sandbox mode The message says what Stripe objected to. Check the key, then
                                run set-up again. Safety > Stripe calls shows every call.
