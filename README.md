# Yash Kapadne: Ad Sales Dashboard

Shows which Meta ad brought each ₹51 signup, who then bought the ₹999 offer, and who joined the 1:1 program.
Netlify Functions + Netlify Database (Postgres), no build step. Passcode protected.

## Go live
1. **Netlify**: deploy this folder. The build creates the database and its tables (`netlify/database/migrations`).
2. Project configuration → Environment variables: `DASH_PASS_HASH`, `TAGMANGO_WEBHOOK_KEY`, later `META_ACCESS_TOKEN` (see `.env.example`). Deploy again after a change.
3. Open the dashboard → **Import** → load the 2026 history file once. Then upload the latest consultation sheet.
4. **Setup** tab: put the tracking script on the landing page, the URL parameters on every ad, and the webhook URLs in TagMango.
5. Make one test purchase through an ad link. It must appear in Leads as **Exact**.

## How the ad is decided
- **Exact**: the visitor clicked an ad, and the order carries the same visitor id, Facebook click id, email or phone.
- **Estimated (high / medium)**: 2026 orders before tracking, matched to purchases Meta reported in the same hour.
- **Ad unclear**: no single ad reached 50%.  **Not in the ₹51 list**: in the consultation sheet, but no ₹51 order was found.
Estimates are stored in separate columns (`est_*`) and never overwrite exact data.

## Rules worth knowing
- 999 buyers = everyone under "Paid members" in the consultation sheet, plus any ₹999 payment from TagMango not yet in the sheet.
- 1:1 closed = status "Closed" in the sheet, or a payment from the 1:1 webhook.
- Rates and cost per 999 buyer only use months up to the last known batch.
- Campaigns with "hiring" or "cashback" in the name are left out of spend (`EXCLUDE_CAMPAIGNS`).

## Files
`public/index.html` page · `public/funnel.js` all the adding up · `public/t.js` tracking script · `api/data.js` data for the page ·
`api/import.js` + `api/_consults.js` imports · `api/_attribute.js` matching · `api/_groups.js` ad names → creative groups · `api/sync.js` daily Meta pull ·
`netlify/functions/` entry points. A table change needs a new numbered folder in `netlify/database/migrations`, and the same change in `db/schema.sql`.
Local test: `node db/dev.mjs` with a `.env.local`. Offline page: `node db/preview.mjs history.json out.html`.

Lead names, phones and emails are private: never commit the history file or the offline page.
