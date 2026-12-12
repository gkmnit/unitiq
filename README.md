# UnitIQ

UnitIQ works out what each customer's AI usage really costs an AI company. It tells Stripe what to bill, and acts before margins slip. It warns customers before a surprise bill, suggests a cheaper plan when one would save them money, and takes the upgrade and payment through Stripe.

Built for the Stripe x The Product Folks "Make it Count" hackathon, December 2026.

## Try it live

- Client side (the finance team's dashboard): **https://unitiq.onrender.com/#/client**
- Customer side (best on a phone): **https://unitiq.onrender.com/#/customer**
- Everything on one page: **https://unitiq.onrender.com**

Every demo login uses the password `Password@123`. One tap logs you in.

The live site runs in practice mode, with a built-in stand-in for Stripe. The same app runs against a real Stripe sandbox on the founder's laptop. It sleeps when idle, so the first visit can take about a minute.

## Downloads

- [UnitIQ-pitch.pdf](downloads/UnitIQ-pitch.pdf): pitch deck, opens anywhere
- [UnitIQ-pitch.pptx](downloads/UnitIQ-pitch.pptx): pitch deck in PowerPoint
- [UnitIQ-app-windows.zip](downloads/UnitIQ-app-windows.zip): the full app, ready to run on a laptop

## A 3 minute tour

1. Open the client link and tap **Dashboard** on Wordbank Translate. You'll see upgrades, moves down, money lost on some customers, a world map and retention.
2. Under **Suggestions**, tap **Send suggestion** for Northgate 1.
3. Open the customer link on a phone and tap **Northgate 1**. The suggestion appears as a notification on their home page.
4. On **Pricing**, upgrade and pay on the Checkout page. Buy a credit pack too.
5. Back on the dashboard, the upgrade, the payment and the new profit show up within a few seconds.

## Stripe products used

- **Billing**: products, prices and subscriptions for every plan
- **Meters and meter events**: usage-based billing per AI resource
- **Checkout**: sign-up, plan upgrades and credit pack purchases
- **Invoices**: billed, paid, and failed payments retried
- **Credit grants**: credits for overcharges, questions and credit packs
- **Subscription schedules**: plan moves that start at renewal
- **Coupons**: goodwill discounts
- **Customer portal**: customers manage their own billing
- **Test clocks**: run a month of usage in minutes
- **Webhooks and events**: payments and plan changes reach the dashboard live
- **Billing alerts**: warnings before a customer passes their limit

## Run it on your own laptop

You need Node.js 22.13 or newer. There's nothing else to install.

1. Download and unzip `UnitIQ-app-windows.zip`.
2. Double click **1 START PRACTICE MODE.cmd**.
3. Open http://localhost:4242

On a Mac or Linux, run `node add-customers.js` and then `node server.js` in the unzipped folder.

To use your own Stripe sandbox, copy `.env.example` to `.env`, add a test key (`sk_test_...`), and double click **2 START REAL STRIPE.cmd**. Live keys are refused.

## How it stays safe

- Stripe test mode only. Live keys are refused.
- Customers never see a company's costs, profit or internal notes.
- No AI makes a money decision. Every price is plain arithmetic, and every message comes from a fixed template.
- Passwords are stored as scrypt hashes. Keys live only in `.env`, which is never committed.
