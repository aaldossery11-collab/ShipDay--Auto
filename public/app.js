'use strict';

/* ShipDay Analytics dashboard.
   All colors come from CSS custom properties (styles.css) so light/dark stay
   in sync; all user-sourced strings enter the DOM via textContent. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  orders: [], // current period, unfiltered by dimension filters
  prevOrders: [], // previous period of equal length (for KPI deltas)
  drivers: [],
  demoMode: false,
  charts: {},
  tableTwins: {},
  ordersSort: { key: 'placedAt', dir: 'desc' },
  driversSort: { key: 'orders', dir: 'desc' },
  ordersShown: 25,
};

const STATUS_LABELS = {
  ALREADY_DELIVERED: 'Delivered',
  FAILED_DELIVERY: 'Failed',
  INCOMPLETE: 'Incomplete',
  CANCELLED: 'Cancelled',
  NOT_ASSIGNED: 'Unassigned',
  NOT_ACCEPTED: 'Not accepted',
  NOT_STARTED_YET: 'Not started',
  STARTED: 'Heading to pickup',
  PICKED_UP: 'Picked up',
  READY_TO_DELIVER: 'Out for delivery',
  ACTIVE: 'Active',
  UNKNOWN: 'Unknown',
};
const statusLabel = (s) => STATUS_LABELS[s] || s.replaceAll('_', ' ').toLowerCase();

// ---------------------------------------------------------------------------
// Theme & color roles
// ---------------------------------------------------------------------------
const cssVar = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function initTheme() {
  const saved = localStorage.getItem('theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = saved || (prefersDark ? 'dark' : 'light');
}

$('#theme-btn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
  render(); // charts re-read the CSS roles for the new mode
});

function hexToRgba(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function lerpHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (sh) => Math.round(((pa >> sh) & 255) + (((pb >> sh) & 255) - ((pa >> sh) & 255)) * t);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
const fmtInt = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
const fmtMoney = (n) =>
  n == null ? '–' : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCompact = (n) => {
  if (n == null) return '–';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1) + 'K';
  return Math.round(n).toLocaleString();
};
const fmtDur = (min) => {
  if (min == null || !Number.isFinite(min)) return '–';
  const m = Math.round(min);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};
const fmtPct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';
const fmtDay = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// ---------------------------------------------------------------------------
// Date range from the filter row
// ---------------------------------------------------------------------------
function currentRange() {
  const preset = $('#f-range').value;
  const end = new Date();
  let start;
  if (preset === 'today') {
    start = new Date();
    start.setHours(0, 0, 0, 0);
  } else if (preset === 'mtd') {
    start = new Date(end.getFullYear(), end.getMonth(), 1);
  } else if (preset === 'custom') {
    const s = $('#f-start').value;
    const e = $('#f-end').value;
    start = s ? new Date(s + 'T00:00:00') : new Date(end.getTime() - 30 * 86400000);
    if (e) {
      const custom = new Date(e + 'T23:59:59');
      if (!Number.isNaN(custom.getTime())) return { start, end: custom };
    }
  } else {
    start = new Date(end.getTime() - Number(preset) * 86400000);
  }
  return { start, end };
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------
async function loadData() {
  const { start, end } = currentRange();
  const span = end.getTime() - start.getTime();
  const fetchStart = new Date(start.getTime() - span); // include previous period for deltas
  document.body.classList.add('loading');
  $('#error-banner').hidden = true;
  try {
    const res = await fetch(
      `/api/orders?start=${encodeURIComponent(fetchStart.toISOString())}&end=${encodeURIComponent(end.toISOString())}`
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error || 'Request failed');
    state.demoMode = data.demoMode;
    $('#demo-badge').hidden = !data.demoMode;
    const startMs = start.getTime();
    state.orders = data.orders.filter((o) => o.placedAt && new Date(o.placedAt) >= startMs);
    state.prevOrders = data.orders.filter((o) => o.placedAt && new Date(o.placedAt) < startMs);
    populateDimensionFilters();
    render();
  } catch (err) {
    const banner = $('#error-banner');
    banner.textContent = `Could not load data: ${err.message}`;
    banner.hidden = false;
  } finally {
    document.body.classList.remove('loading');
  }
}

async function loadDrivers() {
  try {
    const res = await fetch('/api/drivers');
    const data = await res.json();
    if (res.ok) state.drivers = data.drivers;
  } catch {
    /* driver list is a convenience; orders carry driver names too */
  }
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------
function areaOf(order) {
  if (!order.deliveryAddress) return null;
  const parts = order.deliveryAddress.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3) return parts[1];
  return parts[0] || null;
}

function setOptions(select, values, keepValue) {
  const prev = keepValue ? select.value : '';
  while (select.options.length > 1) select.remove(1);
  for (const v of values) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = v;
    select.append(opt);
  }
  if (prev && values.includes(prev)) select.value = prev;
}

function populateDimensionFilters() {
  const uniq = (arr) => Array.from(new Set(arr.filter(Boolean))).sort();
  const driverNames = uniq([
    ...state.orders.map((o) => o.driverName),
    ...state.drivers.map((d) => d.name),
  ]);
  setOptions($('#f-driver'), driverNames, true);
  const statusSelect = $('#f-status');
  const statuses = uniq(state.orders.map((o) => o.status));
  const prev = statusSelect.value;
  while (statusSelect.options.length > 1) statusSelect.remove(1);
  for (const s of statuses) {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = statusLabel(s);
    statusSelect.append(opt);
  }
  if (prev && statuses.includes(prev)) statusSelect.value = prev;
  setOptions($('#f-pickup'), uniq(state.orders.map((o) => o.pickupName)), true);
  setOptions($('#f-area'), uniq(state.orders.map(areaOf)), true);
}

function dimensionFilter(order) {
  const driver = $('#f-driver').value;
  const status = $('#f-status').value;
  const pickup = $('#f-pickup').value;
  const area = $('#f-area').value;
  const q = $('#f-search').value.trim().toLowerCase();
  if (driver && order.driverName !== driver) return false;
  if (status && order.status !== status) return false;
  if (pickup && order.pickupName !== pickup) return false;
  if (area && areaOf(order) !== area) return false;
  if (q) {
    const hay = [order.orderNumber, order.customerName, order.deliveryAddress, order.driverName, order.pickupName]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

const filteredOrders = () => state.orders.filter(dimensionFilter);
const filteredPrev = () => state.prevOrders.filter(dimensionFilter);

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------
const sum = (arr, fn) => arr.reduce((s, x) => s + (fn(x) || 0), 0);
const avg = (arr, fn) => {
  const vals = arr.map(fn).filter((v) => v != null && Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
};

function kpis(orders) {
  const delivered = orders.filter((o) => o.delivered);
  const withOnTime = delivered.filter((o) => o.onTime !== null);
  return {
    total: orders.length,
    delivered: delivered.length,
    onTimeRate: withOnTime.length ? withOnTime.filter((o) => o.onTime).length / withOnTime.length : null,
    avgDuration: avg(delivered, (o) => o.deliveryDurationMin),
    revenue: sum(orders.filter((o) => !o.cancelled), (o) => o.totalCost),
    tips: sum(orders, (o) => o.tip),
    avgDistance: avg(orders, (o) => o.distance),
    problems: orders.filter((o) => o.failed || o.cancelled).length,
  };
}

function timeBuckets(orders, start, end) {
  const spanDays = (end - start) / 86400000;
  const weekly = spanDays > 100;
  const bucketMs = weekly ? 7 * 86400000 : 86400000;
  const first = new Date(start);
  first.setHours(0, 0, 0, 0);
  const buckets = [];
  for (let t = first.getTime(); t <= end.getTime(); t += bucketMs) {
    buckets.push({ t, label: (weekly ? 'wk ' : '') + fmtDay(new Date(t)), orders: 0, revenue: 0 });
  }
  for (const o of orders) {
    const idx = Math.floor((new Date(o.placedAt).getTime() - first.getTime()) / bucketMs);
    if (idx >= 0 && idx < buckets.length) {
      buckets[idx].orders++;
      if (!o.cancelled) buckets[idx].revenue += o.totalCost || 0;
    }
  }
  return buckets;
}

function groupCount(orders, keyFn) {
  const map = new Map();
  for (const o of orders) {
    const k = keyFn(o);
    if (!k) continue;
    map.set(k, (map.get(k) || 0) + 1);
  }
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
}

// ---------------------------------------------------------------------------
// KPI row
// ---------------------------------------------------------------------------
function renderKpis(orders, prev) {
  const cur = kpis(orders);
  const before = kpis(prev);
  const tiles = [
    { label: 'Total orders', value: fmtCompact(cur.total), cur: cur.total, prev: before.total, upGood: true },
    { label: 'Delivered', value: fmtCompact(cur.delivered), cur: cur.delivered, prev: before.delivered, upGood: true },
    { label: 'On-time rate', value: fmtPct(cur.onTimeRate), cur: cur.onTimeRate, prev: before.onTimeRate, upGood: true },
    { label: 'Avg delivery time', value: fmtDur(cur.avgDuration), cur: cur.avgDuration, prev: before.avgDuration, upGood: false },
    { label: 'Revenue', value: fmtCompact(cur.revenue), cur: cur.revenue, prev: before.revenue, upGood: true },
    { label: 'Tips', value: fmtCompact(cur.tips), cur: cur.tips, prev: before.tips, upGood: true },
    { label: 'Avg distance', value: cur.avgDistance == null ? '–' : cur.avgDistance.toFixed(1) + ' km', cur: cur.avgDistance, prev: before.avgDistance, upGood: false },
    { label: 'Failed / cancelled', value: fmtCompact(cur.problems), cur: cur.problems, prev: before.problems, upGood: false },
  ];
  const row = $('#kpi-row');
  row.replaceChildren();
  for (const t of tiles) {
    const tile = document.createElement('div');
    tile.className = 'stat';
    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = t.label;
    const value = document.createElement('div');
    value.className = 'value';
    value.textContent = t.value;
    tile.append(label, value);
    if (t.cur != null && t.prev != null && t.prev !== 0) {
      const pct = (t.cur - t.prev) / Math.abs(t.prev);
      const delta = document.createElement('div');
      const dirUp = pct >= 0;
      const good = dirUp === t.upGood;
      delta.className = 'delta ' + (Math.abs(pct) < 0.005 ? '' : good ? 'up' : 'down');
      delta.textContent = `${dirUp ? '▲' : '▼'} ${Math.abs(pct * 100).toFixed(0)}% vs previous period`;
      tile.append(delta);
    }
    row.append(tile);
  }
}

// ---------------------------------------------------------------------------
// Chart.js shared config
// ---------------------------------------------------------------------------
const crosshair = {
  id: 'crosshair',
  afterDraw(chart) {
    if (chart.config.type !== 'line') return;
    const active = chart.tooltip?.getActiveElements?.() || [];
    if (!active.length) return;
    const { ctx, chartArea } = chart;
    const x = active[0].element.x;
    ctx.save();
    ctx.strokeStyle = cssVar('--baseline');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function baseOptions(horizontal = false) {
  const grid = cssVar('--grid');
  const muted = cssVar('--muted');
  const baseline = cssVar('--baseline');
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: horizontal ? 'nearest' : 'index', intersect: false },
    plugins: {
      legend: { display: false }, // all charts here are single-series; the title names it
      tooltip: {
        backgroundColor: cssVar('--tooltip-bg'),
        titleColor: cssVar('--tooltip-ink'),
        bodyColor: cssVar('--tooltip-ink'),
        padding: 10,
        cornerRadius: 8,
        displayColors: false,
      },
    },
    scales: {
      x: {
        grid: { display: horizontal, color: grid, drawTicks: false },
        border: { color: baseline },
        ticks: { color: muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 },
      },
      y: {
        beginAtZero: true,
        grid: { display: !horizontal, color: grid, drawTicks: false },
        border: { display: false },
        ticks: { color: muted, precision: 0 },
      },
    },
  };
}

function makeChart(key, canvasId, config) {
  state.charts[key]?.destroy();
  state.charts[key] = new Chart($(canvasId), config);
}

function barDataset(values, color) {
  return {
    data: values,
    backgroundColor: color,
    maxBarThickness: 24,
    borderRadius: 4, // rounded data-end…
    borderSkipped: 'start', // …square at the baseline
    categoryPercentage: 0.72,
    barPercentage: 0.9,
    hoverBackgroundColor: color,
  };
}

// ---------------------------------------------------------------------------
// Table twins — every chart's data, reachable without hovering
// ---------------------------------------------------------------------------
function setTableTwin(cardKey, headers, rows) {
  state.tableTwins[cardKey] = { headers, rows };
  const card = document.querySelector(`[data-chart="${cardKey}"]`);
  const twin = card?.querySelector('.chart-table');
  if (!twin || twin.hidden) return;
  renderTwin(twin, headers, rows);
}

function renderTwin(container, headers, rows) {
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const trh = document.createElement('tr');
  headers.forEach((h, i) => {
    const th = document.createElement('th');
    th.textContent = h;
    if (i > 0) th.className = 'num';
    trh.append(th);
  });
  thead.append(trh);
  const tbody = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    row.forEach((cell, i) => {
      const td = document.createElement('td');
      td.textContent = cell;
      if (i > 0) td.className = 'num';
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(thead, tbody);
  container.replaceChildren(table);
}

$$('.table-toggle').forEach((btn) => {
  btn.addEventListener('click', () => {
    const card = btn.closest('.card');
    const key = card.dataset.chart;
    const twin = card.querySelector('.chart-table');
    const plot = card.querySelector('.chart-box, .heatmap');
    const showTable = twin.hidden;
    btn.setAttribute('aria-pressed', String(showTable));
    twin.hidden = !showTable;
    if (plot) plot.style.display = showTable ? 'none' : '';
    if (showTable) {
      const def = state.tableTwins[key];
      if (def) renderTwin(twin, def.headers, def.rows);
    }
  });
});

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------
function renderCharts(orders) {
  const { start, end } = currentRange();
  const s1 = cssVar('--series-1');
  const buckets = timeBuckets(orders, start, end);

  // Orders over time — line, 2px, 10% area wash, crosshair + index tooltip
  makeChart('ordersTrend', '#c-orders-trend', {
    type: 'line',
    data: {
      labels: buckets.map((b) => b.label),
      datasets: [
        {
          label: 'Orders',
          data: buckets.map((b) => b.orders),
          borderColor: s1,
          borderWidth: 2,
          borderJoinStyle: 'round',
          borderCapStyle: 'round',
          fill: true,
          backgroundColor: hexToRgba(s1, 0.1),
          pointRadius: 0,
          pointHitRadius: 24,
          pointHoverRadius: 5,
          pointHoverBackgroundColor: s1,
          pointHoverBorderColor: cssVar('--surface'), // 2px surface ring
          pointHoverBorderWidth: 2,
          tension: 0.25,
        },
      ],
    },
    options: baseOptions(),
    plugins: [crosshair],
  });
  setTableTwin('ordersTrend', ['Period', 'Orders'], buckets.map((b) => [b.label, fmtInt(b.orders)]));

  // Revenue over time — columns
  makeChart('revenueTrend', '#c-revenue-trend', {
    type: 'bar',
    data: {
      labels: buckets.map((b) => b.label),
      datasets: [{ label: 'Revenue', ...barDataset(buckets.map((b) => +b.revenue.toFixed(2)), s1) }],
    },
    options: baseOptions(),
  });
  setTableTwin('revenueTrend', ['Period', 'Revenue'], buckets.map((b) => [b.label, fmtMoney(b.revenue)]));

  // Status breakdown — horizontal bars, one hue (magnitude comparison)
  const statuses = groupCount(orders, (o) => statusLabel(o.status));
  makeChart('statusBreakdown', '#c-status', {
    type: 'bar',
    data: {
      labels: statuses.map(([k]) => k),
      datasets: [{ label: 'Orders', ...barDataset(statuses.map(([, v]) => v), s1) }],
    },
    options: { ...baseOptions(true), indexAxis: 'y' },
  });
  setTableTwin('statusBreakdown', ['Status', 'Orders'], statuses.map(([k, v]) => [k, fmtInt(v)]));

  // Deliveries by driver — horizontal bars, top 10
  const byDriver = groupCount(orders.filter((o) => o.delivered), (o) => o.driverName).slice(0, 10);
  makeChart('driverDeliveries', '#c-drivers', {
    type: 'bar',
    data: {
      labels: byDriver.map(([k]) => k),
      datasets: [{ label: 'Deliveries', ...barDataset(byDriver.map(([, v]) => v), s1) }],
    },
    options: { ...baseOptions(true), indexAxis: 'y' },
  });
  setTableTwin('driverDeliveries', ['Driver', 'Deliveries'], byDriver.map(([k, v]) => [k, fmtInt(v)]));

  // Avg delivery time by hour of day — columns
  const byHour = Array.from({ length: 24 }, (_, h) => ({ h, vals: [] }));
  for (const o of orders) {
    if (o.deliveryDurationMin != null && o.placedAt) {
      byHour[new Date(o.placedAt).getHours()].vals.push(o.deliveryDurationMin);
    }
  }
  const hourAvg = byHour.map((b) => (b.vals.length ? b.vals.reduce((a, c) => a + c, 0) / b.vals.length : null));
  const durOpts = baseOptions();
  durOpts.plugins.tooltip.callbacks = { label: (ctx) => fmtDur(ctx.parsed.y) };
  makeChart('durationByHour', '#c-duration-hour', {
    type: 'bar',
    data: {
      labels: byHour.map((b) => `${b.h}:00`),
      datasets: [{ label: 'Avg minutes', ...barDataset(hourAvg.map((v) => (v == null ? null : +v.toFixed(1))), s1) }],
    },
    options: durOpts,
  });
  setTableTwin('durationByHour', ['Hour', 'Avg delivery time'],
    byHour.map((b, i) => [`${b.h}:00`, fmtDur(hourAvg[i])]));

  // Top delivery areas — horizontal bars, top 8
  const areas = groupCount(orders, areaOf).slice(0, 8);
  makeChart('topAreas', '#c-areas', {
    type: 'bar',
    data: {
      labels: areas.map(([k]) => k),
      datasets: [{ label: 'Orders', ...barDataset(areas.map(([, v]) => v), s1) }],
    },
    options: { ...baseOptions(true), indexAxis: 'y' },
  });
  setTableTwin('topAreas', ['Area', 'Orders'], areas.map(([k, v]) => [k, fmtInt(v)]));

  // Distance distribution — histogram
  const withDist = orders.filter((o) => o.distance != null);
  const binSize = 2;
  const maxBin = 16;
  const bins = [];
  for (let lo = 0; lo < maxBin; lo += binSize) bins.push({ label: `${lo}–${lo + binSize} km`, n: 0 });
  bins.push({ label: `${maxBin}+ km`, n: 0 });
  for (const o of withDist) {
    const idx = Math.min(Math.floor(o.distance / binSize), bins.length - 1);
    bins[idx].n++;
  }
  makeChart('distanceHist', '#c-distance', {
    type: 'bar',
    data: {
      labels: bins.map((b) => b.label),
      datasets: [{ label: 'Deliveries', ...barDataset(bins.map((b) => b.n), s1) }],
    },
    options: baseOptions(),
  });
  setTableTwin('distanceHist', ['Distance', 'Deliveries'], bins.map((b) => [b.label, fmtInt(b.n)]));
}

// ---------------------------------------------------------------------------
// Heatmap: hour × weekday (custom grid, sequential single-hue ramp)
// ---------------------------------------------------------------------------
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function renderHeatmap(orders) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const o of orders) {
    if (!o.placedAt) continue;
    const d = new Date(o.placedAt);
    grid[d.getDay()][d.getHours()]++;
  }
  const max = Math.max(1, ...grid.flat());
  const lo = cssVar('--seq-lo');
  const hi = cssVar('--seq-hi');
  const surface = cssVar('--surface');
  const el = $('#heatmap');
  el.replaceChildren();

  const corner = document.createElement('div');
  corner.className = 'hm-corner';
  el.append(corner);
  for (let h = 0; h < 24; h++) {
    const c = document.createElement('div');
    c.className = 'hm-collabel';
    c.textContent = h % 3 === 0 ? String(h) : '';
    el.append(c);
  }
  const tooltip = $('#tooltip');
  for (let d = 0; d < 7; d++) {
    const rl = document.createElement('div');
    rl.className = 'hm-rowlabel';
    rl.textContent = DOW[d];
    el.append(rl);
    for (let h = 0; h < 24; h++) {
      const cell = document.createElement('div');
      cell.className = 'hm-cell';
      const v = grid[d][h];
      cell.style.background = v === 0 ? surface : lerpHex(lo, hi, Math.sqrt(v / max));
      cell.tabIndex = 0;
      const show = (x, y) => {
        tooltip.replaceChildren();
        const val = document.createElement('div');
        val.className = 't-value';
        val.textContent = `${v} order${v === 1 ? '' : 's'}`;
        const lbl = document.createElement('div');
        lbl.textContent = `${DOW[d]} ${h}:00–${h + 1}:00`;
        tooltip.append(val, lbl);
        tooltip.hidden = false;
        tooltip.style.left = Math.min(x + 12, window.innerWidth - 180) + 'px';
        tooltip.style.top = y + 14 + 'px';
      };
      cell.addEventListener('pointermove', (e) => show(e.clientX, e.clientY));
      cell.addEventListener('focus', () => {
        const r = cell.getBoundingClientRect();
        show(r.left + r.width / 2, r.bottom);
      });
      cell.addEventListener('pointerleave', () => (tooltip.hidden = true));
      cell.addEventListener('blur', () => (tooltip.hidden = true));
      el.append(cell);
    }
  }
  // scale legend: low → high
  const legend = document.createElement('div');
  legend.className = 'hm-legend';
  const low = document.createElement('span');
  low.textContent = '0';
  const swatches = document.createElement('div');
  swatches.className = 'hm-swatches';
  for (let i = 0; i <= 4; i++) {
    const s = document.createElement('span');
    s.className = 'hm-swatch';
    s.style.background = i === 0 ? surface : lerpHex(lo, hi, Math.sqrt(i / 4));
    swatches.append(s);
  }
  const high = document.createElement('span');
  high.textContent = `${max} orders/hr`;
  legend.append(low, swatches, high);
  el.append(legend);

  setTableTwin(
    'heatmap',
    ['Day', ...Array.from({ length: 24 }, (_, h) => `${h}:00`)],
    grid.map((row, d) => [DOW[d], ...row.map(String)])
  );
}

// ---------------------------------------------------------------------------
// Driver performance table
// ---------------------------------------------------------------------------
function driverStats(orders) {
  const map = new Map();
  for (const o of orders) {
    const name = o.driverName || 'Unassigned';
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(o);
  }
  return Array.from(map.entries()).map(([name, list]) => {
    const delivered = list.filter((o) => o.delivered);
    const withOnTime = delivered.filter((o) => o.onTime !== null);
    return {
      name,
      orders: list.length,
      delivered: delivered.length,
      onTimeRate: withOnTime.length ? withOnTime.filter((o) => o.onTime).length / withOnTime.length : null,
      avgDuration: avg(delivered, (o) => o.deliveryDurationMin),
      revenue: sum(list.filter((o) => !o.cancelled), (o) => o.totalCost),
      tips: sum(list, (o) => o.tip),
      avgDistance: avg(list, (o) => o.distance),
    };
  });
}

function renderDriverTable(orders) {
  const rows = driverStats(orders);
  const { key, dir } = state.driversSort;
  rows.sort((a, b) => {
    const va = a[key] ?? -Infinity;
    const vb = b[key] ?? -Infinity;
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return dir === 'asc' ? cmp : -cmp;
  });
  const tbody = $('#driver-table tbody');
  tbody.replaceChildren();
  for (const r of rows) {
    const tr = document.createElement('tr');
    const cells = [
      r.name,
      fmtInt(r.orders),
      fmtInt(r.delivered),
      fmtPct(r.onTimeRate),
      fmtDur(r.avgDuration),
      fmtMoney(r.revenue),
      fmtMoney(r.tips),
      r.avgDistance == null ? '–' : r.avgDistance.toFixed(1) + ' km',
    ];
    cells.forEach((c, i) => {
      const td = document.createElement('td');
      td.textContent = c;
      if (i > 0) td.className = 'num';
      tr.append(td);
    });
    tbody.append(tr);
  }
  markSortedHeader('#driver-table', state.driversSort);
}

// ---------------------------------------------------------------------------
// Orders table
// ---------------------------------------------------------------------------
const STATUS_DOT = (status, delivered, failed, cancelled) => {
  if (delivered) return '#0ca30c'; // good
  if (failed) return '#d03b3b'; // critical
  if (cancelled) return '#ec835a'; // serious
  return cssVar('--series-1'); // in progress
};

function renderOrdersTable(orders) {
  const { key, dir } = state.ordersSort;
  const sorted = [...orders].sort((a, b) => {
    const va = a[key] ?? '';
    const vb = b[key] ?? '';
    const cmp = typeof va === 'string' && typeof vb === 'string' ? va.localeCompare(vb) : (va || 0) - (vb || 0);
    return dir === 'asc' ? cmp : -cmp;
  });
  $('#orders-count').textContent = `${sorted.length.toLocaleString()} orders in view`;
  const tbody = $('#orders-table tbody');
  tbody.replaceChildren();
  for (const o of sorted.slice(0, state.ordersShown)) {
    const tr = document.createElement('tr');

    const tdNum = document.createElement('td');
    tdNum.textContent = o.orderNumber || o.id || '–';
    const tdPlaced = document.createElement('td');
    tdPlaced.textContent = fmtDate(o.placedAt);

    const tdStatus = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = 'status-pill';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = STATUS_DOT(o.status, o.delivered, o.failed, o.cancelled);
    const lbl = document.createElement('span');
    lbl.textContent = statusLabel(o.status);
    pill.append(dot, lbl);
    tdStatus.append(pill);

    const rest = [
      o.driverName || '–',
      o.pickupName || '–',
      o.deliveryAddress || '–',
    ].map((v) => {
      const td = document.createElement('td');
      td.textContent = v;
      return td;
    });
    const nums = [
      fmtDur(o.deliveryDurationMin),
      o.distance == null ? '–' : o.distance.toFixed(1) + ' km',
      o.tip ? fmtMoney(o.tip) : '–',
      fmtMoney(o.totalCost),
    ].map((v) => {
      const td = document.createElement('td');
      td.className = 'num';
      td.textContent = v;
      return td;
    });
    tr.append(tdNum, tdPlaced, tdStatus, ...rest, ...nums);
    tbody.append(tr);
  }
  $('#show-more').hidden = sorted.length <= state.ordersShown;
  markSortedHeader('#orders-table', state.ordersSort);
}

function markSortedHeader(tableSel, sort) {
  $$(tableSel + ' th').forEach((th) => {
    th.classList.toggle('sorted-asc', th.dataset.sort === sort.key && sort.dir === 'asc');
    th.classList.toggle('sorted-desc', th.dataset.sort === sort.key && sort.dir === 'desc');
  });
}

function bindSortable(tableSel, sortState, rerender) {
  $$(tableSel + ' th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (sortState.key === key) sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
      else {
        sortState.key = key;
        sortState.dir = 'desc';
      }
      rerender();
    });
  });
}

// ---------------------------------------------------------------------------
// CSV export of the filtered slice
// ---------------------------------------------------------------------------
function exportCsv() {
  const orders = filteredOrders();
  const cols = [
    'orderNumber', 'status', 'placedAt', 'assignedAt', 'pickedUpAt', 'deliveredAt', 'expectedAt',
    'driverName', 'pickupName', 'customerName', 'deliveryAddress', 'distance',
    'deliveryDurationMin', 'totalDurationMin', 'onTime', 'totalCost', 'deliveryFee', 'tip', 'tax',
  ];
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  const lines = [cols.join(',')];
  for (const o of orders) lines.push(cols.map((c) => esc(o[c])).join(','));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `shipday-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------------------------------------------------------------------
// Render everything against the same filtered slice
// ---------------------------------------------------------------------------
function render() {
  const orders = filteredOrders();
  renderKpis(orders, filteredPrev());
  renderCharts(orders);
  renderHeatmap(orders);
  renderDriverTable(orders);
  renderOrdersTable(orders);
}

// ---------------------------------------------------------------------------
// Wire up
// ---------------------------------------------------------------------------
$('#f-range').addEventListener('change', () => {
  const custom = $('#f-range').value === 'custom';
  $('#f-custom-start-wrap').hidden = !custom;
  $('#f-custom-end-wrap').hidden = !custom;
  if (!custom) loadData();
});
$('#f-start').addEventListener('change', loadData);
$('#f-end').addEventListener('change', loadData);
for (const id of ['#f-driver', '#f-status', '#f-pickup', '#f-area']) {
  $(id).addEventListener('change', render);
}
let searchTimer;
$('#f-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(render, 200);
});
$('#refresh-btn').addEventListener('click', loadData);
$('#export-btn').addEventListener('click', exportCsv);
$('#show-more').addEventListener('click', () => {
  state.ordersShown += 50;
  renderOrdersTable(filteredOrders());
});
bindSortable('#orders-table', state.ordersSort, () => renderOrdersTable(filteredOrders()));
bindSortable('#driver-table', state.driversSort, () => renderDriverTable(filteredOrders()));

initTheme();
loadDrivers().then(loadData);
