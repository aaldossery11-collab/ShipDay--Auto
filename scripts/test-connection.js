'use strict';

/**
 * Verifies the live ShipDay connection end-to-end:
 *   1. API key present and accepted (auth check via /carriers)
 *   2. Orders retrievable (POST /orders/query, falling back to GET /orders)
 *   3. Normalizer coverage: how many real orders yield each analytics field,
 *      so gaps in field mapping are visible immediately.
 *
 * Run with: npm run test:connection
 */

require('dotenv').config();
const shipday = require('../lib/shipday');

const API_KEY = (process.env.SHIPDAY_API_KEY || '').trim();

const ok = (msg) => console.log(`  ✔ ${msg}`);
const bad = (msg) => console.log(`  ✘ ${msg}`);

function explain(err) {
  if (err.status === 401) {
    return 'ShipDay rejected the API key (401). Check SHIPDAY_API_KEY in .env against Dashboard → Integrations.';
  }
  if (err.status === 403 && /allowlist|egress|network/i.test(err.message)) {
    return 'The network blocked the request before it reached ShipDay (egress policy). Allow api.shipday.com and re-run.';
  }
  if (err.status === 403) {
    return 'ShipDay returned 403 — the key may lack API access on your plan.';
  }
  return err.message;
}

async function main() {
  console.log('ShipDay connection test\n');

  if (!API_KEY) {
    bad('No SHIPDAY_API_KEY in .env — the app would run in demo mode.');
    process.exit(1);
  }
  ok(`API key found (${API_KEY.slice(0, 6)}…)`);

  // 1. Auth + drivers
  let carriers;
  try {
    carriers = await shipday.fetchCarriers(API_KEY);
    ok(`Auth accepted — ${carriers.length} driver(s) on the account`);
  } catch (err) {
    bad(`Driver fetch failed: ${explain(err)}`);
    process.exit(1);
  }

  // 2. Orders (last 30 days)
  const end = new Date();
  const start = new Date(end.getTime() - 30 * 86400000);
  let rawOrders;
  try {
    rawOrders = await shipday.fetchOrders(API_KEY, start.toISOString(), end.toISOString());
    ok(`Fetched ${rawOrders.length} order(s) for the last 30 days`);
  } catch (err) {
    bad(`Order fetch failed: ${explain(err)}`);
    process.exit(1);
  }

  if (!rawOrders.length) {
    console.log('\nNo orders in the last 30 days — connection works, nothing to analyze yet.');
    return;
  }

  // 3. Normalizer coverage over real data
  const normalized = rawOrders.map(shipday.normalizeOrder);
  const fields = [
    'orderNumber', 'status', 'driverName', 'pickupName', 'deliveryAddress',
    'placedAt', 'pickedUpAt', 'deliveredAt', 'expectedAt',
    'deliveryDurationMin', 'distance', 'totalCost', 'deliveryFee', 'tip',
  ];
  console.log('\nNormalizer coverage (non-empty per field):');
  const gaps = [];
  for (const f of fields) {
    const n = normalized.filter((o) => o[f] !== null && o[f] !== undefined).length;
    const pct = Math.round((100 * n) / normalized.length);
    console.log(`  ${f.padEnd(20)} ${String(pct).padStart(3)}%  (${n}/${normalized.length})`);
    if (pct === 0) gaps.push(f);
  }
  const statuses = [...new Set(normalized.map((o) => o.status))];
  console.log(`\nStatuses seen: ${statuses.join(', ')}`);

  if (gaps.length) {
    console.log(
      `\n⚠ Fields with 0% coverage: ${gaps.join(', ')}.\n` +
        'Below is one raw order (names/addresses redacted) — share this shape to get the field mapping fixed:'
    );
    console.log(JSON.stringify(redact(rawOrders[0]), null, 2));
  } else {
    console.log('\nAll analytics fields mapped — the dashboard is fully live. ✔');
  }
}

// Redact person-identifying values but keep the object SHAPE, which is what
// the normalizer needs.
function redact(obj) {
  const SENSITIVE = /name|address|phone|email|instruction|note/i;
  if (Array.isArray(obj)) return obj.slice(0, 2).map(redact);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = SENSITIVE.test(k) && typeof v === 'string' ? '<redacted>' : redact(v);
    }
    return out;
  }
  return obj;
}

main().catch((err) => {
  bad(`Unexpected error: ${err.message}`);
  process.exit(1);
});
