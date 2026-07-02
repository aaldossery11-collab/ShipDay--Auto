'use strict';

/**
 * Minimal ShipDay REST API client + order normalizer.
 *
 * Auth: every request carries `Authorization: Basic <API_KEY>`.
 * Docs: https://docs.shipday.com/reference
 */

const BASE_URL = 'https://api.shipday.com';

class ShipdayError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ShipdayError';
    this.status = status;
  }
}

async function request(apiKey, method, path, body) {
  const res = await fetch(BASE_URL + path, {
    method,
    headers: {
      Authorization: `Basic ${apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ShipdayError(
      `ShipDay API ${method} ${path} failed: ${res.status} ${res.statusText} ${text}`.trim(),
      res.status
    );
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ShipdayError(`ShipDay API returned non-JSON response for ${path}`, res.status);
  }
}

/**
 * Fetch orders in a date range. Tries the order-query endpoint first
 * (POST /orders/query with startTime/endTime); if that endpoint is not
 * available on the account, falls back to GET /orders and filters locally.
 */
async function fetchOrders(apiKey, startIso, endIso) {
  const toShipdayTime = (iso) => iso.replace(/\.\d{3}Z$/, '').replace(/Z$/, '');
  try {
    const result = await request(apiKey, 'POST', '/orders/query', {
      startTime: toShipdayTime(startIso),
      endTime: toShipdayTime(endIso),
    });
    const list = Array.isArray(result) ? result : result?.orders || result?.data || [];
    if (Array.isArray(list)) return list;
  } catch (err) {
    // 404/405 → endpoint unavailable on this plan; anything else is a real error.
    if (![404, 405].includes(err.status)) throw err;
  }
  const all = await request(apiKey, 'GET', '/orders');
  const list = Array.isArray(all) ? all : all?.orders || [];
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  return list.filter((o) => {
    const t = pickTime(o, ['placementTime', 'createdAt', 'orderTime']);
    if (!t) return true; // keep orders we can't date rather than silently dropping them
    const ms = new Date(t).getTime();
    return ms >= start && ms <= end;
  });
}

async function fetchCarriers(apiKey) {
  const result = await request(apiKey, 'GET', '/carriers');
  return Array.isArray(result) ? result : result?.carriers || [];
}

// ---------------------------------------------------------------------------
// Normalization: ShipDay order objects vary in shape across API versions, so
// every field access below is defensive. The output is the flat record the
// dashboard's analytics run on.
// ---------------------------------------------------------------------------

function get(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur == null) return undefined;
    cur = cur[key];
  }
  return cur;
}

function firstDefined(obj, paths) {
  for (const p of paths) {
    const v = get(obj, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function pickTime(order, keys) {
  const log = order.activityLog || order.orderActivity || {};
  for (const k of keys) {
    const v = log[k] ?? order[k];
    if (v) return v;
  }
  return undefined;
}

function toIso(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Map a raw ShipDay order to the flat analytics record used by the dashboard. */
function normalizeOrder(raw) {
  const status = String(
    firstDefined(raw, ['orderStatus.orderState', 'orderStatus', 'status', 'orderState']) ??
      'UNKNOWN'
  ).toUpperCase();

  const placedAt = toIso(pickTime(raw, ['placementTime', 'createdAt', 'orderTime']));
  const assignedAt = toIso(pickTime(raw, ['assignedTime']));
  const pickedUpAt = toIso(pickTime(raw, ['pickedUpTime', 'pickupTime']));
  const deliveredAt = toIso(pickTime(raw, ['deliveryTime', 'deliveredTime', 'arrivedTime']));
  const expectedAt = toIso(
    pickTime(raw, ['expectedDeliveryTime', 'expectedDeliveryDate', 'deliveryDate'])
  );

  const durationMin =
    pickedUpAt && deliveredAt
      ? Math.round((new Date(deliveredAt) - new Date(pickedUpAt)) / 60000)
      : null;
  const totalMin =
    placedAt && deliveredAt
      ? Math.round((new Date(deliveredAt) - new Date(placedAt)) / 60000)
      : null;

  const delivered = status.includes('DELIVERED') && !status.includes('READY');
  const failed = status.includes('FAILED') || status.includes('INCOMPLETE');
  const cancelled = status.includes('CANCEL');
  const onTime =
    delivered && deliveredAt && expectedAt
      ? new Date(deliveredAt) <= new Date(expectedAt)
      : null;

  return {
    id: firstDefined(raw, ['orderId', 'id']) ?? null,
    orderNumber: firstDefined(raw, ['orderNumber', 'orderNo']) ?? null,
    status,
    delivered,
    failed,
    cancelled,
    driverId: firstDefined(raw, ['assignedCarrier.id', 'carrierId', 'assignedCarrierId']) ?? null,
    driverName:
      firstDefined(raw, ['assignedCarrier.name', 'carrier.name', 'assignedCarrierName']) ?? null,
    pickupName:
      firstDefined(raw, ['restaurant.name', 'pickup.name', 'restaurantName', 'pickupName']) ??
      null,
    customerName: firstDefined(raw, ['customer.name', 'customerName']) ?? null,
    deliveryAddress:
      firstDefined(raw, ['customer.address', 'delivery.address', 'deliveryAddress']) ?? null,
    deliveryLat: toNumber(firstDefined(raw, ['customer.latitude', 'delivery.latitude'])),
    deliveryLng: toNumber(firstDefined(raw, ['customer.longitude', 'delivery.longitude'])),
    distance: toNumber(firstDefined(raw, ['distance', 'deliveryDistance'])),
    placedAt,
    assignedAt,
    pickedUpAt,
    deliveredAt,
    expectedAt,
    deliveryDurationMin: durationMin,
    totalDurationMin: totalMin,
    onTime,
    totalCost: toNumber(firstDefined(raw, ['costing.totalCost', 'totalCost', 'totalOrderCost'])),
    deliveryFee: toNumber(firstDefined(raw, ['costing.deliveryFee', 'deliveryFee'])),
    tip: toNumber(firstDefined(raw, ['costing.tip', 'tip', 'tips'])),
    tax: toNumber(firstDefined(raw, ['costing.tax', 'tax'])),
  };
}

function normalizeCarrier(raw) {
  return {
    id: firstDefined(raw, ['id', 'carrierId']) ?? null,
    name: firstDefined(raw, ['name', 'carrierName']) ?? 'Unknown',
    phone: firstDefined(raw, ['phoneNumber', 'phone']) ?? null,
    email: firstDefined(raw, ['email', 'emailAddress']) ?? null,
    isActive: Boolean(firstDefined(raw, ['isActive', 'active']) ?? true),
    isOnShift: Boolean(firstDefined(raw, ['isOnShift', 'onShift']) ?? false),
  };
}

module.exports = {
  fetchOrders,
  fetchCarriers,
  normalizeOrder,
  normalizeCarrier,
  ShipdayError,
};
