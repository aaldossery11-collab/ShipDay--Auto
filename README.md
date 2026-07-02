# ShipDay Analytics

A self-hosted analytics and filtration dashboard for [ShipDay](https://www.shipday.com/) delivery data — the deep analysis ShipDay's built-in reporting doesn't give you.

![Dashboard](docs/screenshot-light.png)

## What you get

- **KPI row** — total orders, delivered, on-time rate, average delivery time, revenue, tips, average distance, failed/cancelled — each with a change indicator vs the previous period.
- **Trends** — orders and revenue over time (daily, or weekly for long ranges).
- **Driver analytics** — deliveries per driver, plus a full performance table: on-time %, average delivery time, revenue, tips, average distance.
- **Delivery time analysis** — average delivery duration by hour of day; on-time vs late.
- **Demand heatmap** — order volume by hour of day × day of week, to plan driver shifts.
- **Geographic analysis** — top delivery areas and delivery-distance distribution.
- **Filtration** — everything above is scoped by one filter row: date range (today / 7 / 30 / 90 days / month-to-date / custom), driver, status, pickup location, area, and free-text search across order number, customer, and address.
- **Orders table** — sortable, searchable, with **CSV export** of exactly the filtered slice you're looking at.
- Every chart has a **table view** toggle (accessible, copy-pasteable numbers), tooltips on hover and keyboard focus, and full **light / dark mode**.

## Quick start

Requires Node.js 18+.

```bash
npm install
npm start
```

Open http://localhost:3000. With no API key configured the app runs in **demo mode** with realistic sample data, so you can explore everything immediately.

## Connecting your real ShipDay account

1. In the ShipDay Dashboard, go to **Integrations** and copy your **API key**.
2. Copy `.env.example` to `.env` and paste the key:

   ```bash
   cp .env.example .env
   # then edit .env:
   # SHIPDAY_API_KEY=your-key-here
   ```

3. Restart the server (`npm start`). The header's "Demo data" badge disappears and all analytics run on your live orders and drivers.

To verify the live connection end-to-end (key accepted, orders retrievable, every analytics field mapped against your account's real data):

```bash
npm run test:connection
```

It prints per-field coverage; if any field shows 0%, it also prints one redacted raw order so the field mapping in `lib/shipday.js` can be adjusted to your account's format.

The server keeps your API key private — the browser only ever talks to the local server, never to ShipDay directly. Responses are cached for 2 minutes so playing with filters doesn't hammer the ShipDay API.

## How it works

```
browser (public/)  ──►  Express server (server.js)  ──►  ShipDay REST API
   charts, filters        /api/orders, /api/drivers        Basic <API_KEY>
   & tables               normalization + caching          (or demo data)
```

- `lib/shipday.js` — ShipDay API client. Uses `POST /orders/query` with a time range, falling back to `GET /orders` if the query endpoint isn't available on your plan. Order objects are normalized defensively into flat analytics records (timestamps, durations, costing, driver, status).
- `lib/demo-data.js` — seeded generator for demo mode.
- `public/` — the dashboard. Charts are Chart.js; the heatmap and tables are plain HTML. All aggregation and filtration happens client-side on the fetched slice, so filters are instant.

## Roadmap ideas

- Map view of delivery drop-offs (needs lat/lng from your orders).
- Scheduled email/PDF reports.
- Customer analytics (repeat customers, cohorts).
