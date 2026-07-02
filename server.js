'use strict';

require('dotenv').config();
const path = require('path');
const express = require('express');
const shipday = require('./lib/shipday');
const demo = require('./lib/demo-data');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = (process.env.SHIPDAY_API_KEY || '').trim();
const DEMO_MODE = !API_KEY;

app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/chartjs', express.static(path.join(__dirname, 'node_modules/chart.js/dist')));

// Small in-memory cache so filter changes in the UI don't hammer the ShipDay API.
const cache = new Map();
const CACHE_TTL_MS = 2 * 60 * 1000;

function cached(key, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.value);
  return Promise.resolve(loader()).then((value) => {
    cache.set(key, { at: Date.now(), value });
    return value;
  });
}

let demoOrders = null;
function getDemoOrders() {
  if (!demoOrders) demoOrders = demo.generateOrders();
  return demoOrders;
}

app.get('/api/config', (req, res) => {
  res.json({ demoMode: DEMO_MODE });
});

app.get('/api/orders', async (req, res) => {
  const end = req.query.end ? new Date(req.query.end) : new Date();
  const start = req.query.start
    ? new Date(req.query.start)
    : new Date(end.getTime() - 30 * 86400000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return res.status(400).json({ error: 'Invalid start/end date' });
  }

  try {
    let orders;
    if (DEMO_MODE) {
      orders = getDemoOrders().filter((o) => {
        const t = new Date(o.placedAt).getTime();
        return t >= start.getTime() && t <= end.getTime();
      });
    } else {
      const raw = await cached(`orders:${start.toISOString()}:${end.toISOString()}`, () =>
        shipday.fetchOrders(API_KEY, start.toISOString(), end.toISOString())
      );
      orders = raw.map(shipday.normalizeOrder);
    }
    res.json({ orders, demoMode: DEMO_MODE });
  } catch (err) {
    console.error(err);
    res.status(502).json({
      error: 'Failed to fetch orders from ShipDay',
      detail: err.message,
    });
  }
});

app.get('/api/drivers', async (req, res) => {
  try {
    let drivers;
    if (DEMO_MODE) {
      drivers = demo.demoCarriers();
    } else {
      const raw = await cached('carriers', () => shipday.fetchCarriers(API_KEY));
      drivers = raw.map(shipday.normalizeCarrier);
    }
    res.json({ drivers, demoMode: DEMO_MODE });
  } catch (err) {
    console.error(err);
    res.status(502).json({
      error: 'Failed to fetch drivers from ShipDay',
      detail: err.message,
    });
  }
});

app.listen(PORT, () => {
  console.log(`ShipDay Analytics running at http://localhost:${PORT}`);
  console.log(
    DEMO_MODE
      ? 'Mode: DEMO (no SHIPDAY_API_KEY set — showing sample data). Copy .env.example to .env and add your key to connect your real account.'
      : 'Mode: LIVE (connected to ShipDay API)'
  );
});
