'use strict';

/**
 * Demo mode: generates ~120 days of realistic delivery data so the dashboard
 * is fully explorable before a ShipDay API key is configured. The generator
 * is seeded, so the demo numbers are stable across restarts.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DRIVERS = [
  { id: 1, name: 'Ahmed Al-Rashid', speed: 1.0, reliability: 0.97 },
  { id: 2, name: 'Mohammed Hassan', speed: 0.9, reliability: 0.95 },
  { id: 3, name: 'Khalid Omar', speed: 1.15, reliability: 0.9 },
  { id: 4, name: 'Yousef Ibrahim', speed: 1.05, reliability: 0.98 },
  { id: 5, name: 'Sara Abdullah', speed: 0.85, reliability: 0.99 },
  { id: 6, name: 'Faisal Nasser', speed: 1.2, reliability: 0.88 },
  { id: 7, name: 'Omar Saleh', speed: 0.95, reliability: 0.93 },
  { id: 8, name: 'Layla Mansour', speed: 1.1, reliability: 0.96 },
];

const PICKUPS = [
  { name: 'Downtown Kitchen', weight: 3 },
  { name: 'Al Nakheel Branch', weight: 2.2 },
  { name: 'Marina Grill', weight: 1.6 },
  { name: 'City Center Cafe', weight: 1.2 },
  { name: 'North Warehouse', weight: 0.8 },
];

const AREAS = [
  { name: 'Al Olaya', weight: 2.5, dist: [2, 6] },
  { name: 'Al Malaz', weight: 2.0, dist: [3, 8] },
  { name: 'Al Nakheel', weight: 1.8, dist: [2, 7] },
  { name: 'King Fahd District', weight: 1.6, dist: [4, 9] },
  { name: 'Al Murabba', weight: 1.3, dist: [3, 7] },
  { name: 'Al Sulimaniyah', weight: 1.2, dist: [4, 10] },
  { name: 'Al Rawdah', weight: 1.0, dist: [5, 12] },
  { name: 'Diplomatic Quarter', weight: 0.7, dist: [6, 14] },
  { name: 'Al Yasmin', weight: 0.6, dist: [8, 16] },
];

function weightedPick(rand, items) {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let r = rand() * total;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return items[items.length - 1];
}

// Hourly demand curve: lunch and dinner peaks.
const HOUR_WEIGHTS = [
  0.1, 0.05, 0.02, 0.02, 0.02, 0.05, 0.2, 0.4, 0.6, 0.8, 1.2, 2.2, 2.8, 2.4, 1.4, 1.0, 1.1, 1.6,
  2.6, 3.0, 2.6, 1.8, 1.0, 0.4,
];

function generateOrders(days = 120) {
  const rand = mulberry32(20260702);
  const orders = [];
  const now = new Date();
  now.setMinutes(0, 0, 0);
  let orderSeq = 10000;

  for (let d = days - 1; d >= 0; d--) {
    const day = new Date(now.getTime() - d * 86400000);
    const dow = day.getDay();
    // Weekends busier; slow long-term growth toward today.
    const weekendBoost = dow === 5 || dow === 6 ? 1.35 : 1.0;
    const growth = 0.8 + (0.4 * (days - d)) / days;
    const dailyTarget = Math.round((28 + rand() * 14) * weekendBoost * growth);

    for (let i = 0; i < dailyTarget; i++) {
      const hour = weightedPick(
        rand,
        HOUR_WEIGHTS.map((w, h) => ({ weight: w, hour: h }))
      ).hour;
      const placed = new Date(day);
      placed.setHours(hour, Math.floor(rand() * 60), Math.floor(rand() * 60), 0);
      if (placed > new Date()) continue;

      const driver = DRIVERS[Math.floor(rand() * DRIVERS.length)];
      const pickup = weightedPick(rand, PICKUPS);
      const area = weightedPick(rand, AREAS);
      const distance = +(area.dist[0] + rand() * (area.dist[1] - area.dist[0])).toFixed(1);

      const assignMin = 2 + rand() * 10;
      const prepMin = 8 + rand() * 18;
      const driveMin = (distance * 2.4 + 4 + rand() * 12) / driver.speed;
      const promisedMin = 45 + Math.round(rand() * 3) * 5;

      const assignedAt = new Date(placed.getTime() + assignMin * 60000);
      const pickedUpAt = new Date(assignedAt.getTime() + prepMin * 60000);
      const deliveredAt = new Date(pickedUpAt.getTime() + driveMin * 60000);
      const expectedAt = new Date(placed.getTime() + promisedMin * 60000);

      const roll = rand();
      let status = 'ALREADY_DELIVERED';
      if (roll > driver.reliability) status = 'FAILED_DELIVERY';
      else if (roll > driver.reliability - 0.02) status = 'CANCELLED';
      // Recent orders may still be in flight.
      const ageMin = (Date.now() - placed.getTime()) / 60000;
      if (status === 'ALREADY_DELIVERED' && ageMin < 90) {
        status = ageMin < 20 ? 'NOT_STARTED_YET' : ageMin < 50 ? 'PICKED_UP' : 'STARTED';
      }

      const delivered = status === 'ALREADY_DELIVERED';
      const subtotal = 25 + rand() * 140;
      const deliveryFee = +(8 + Math.round(distance) * 0.8).toFixed(2);
      const tip = delivered && rand() < 0.65 ? +(3 + rand() * 15).toFixed(2) : 0;
      const tax = +(subtotal * 0.15).toFixed(2);

      orders.push({
        id: orderSeq,
        orderNumber: `SD-${orderSeq++}`,
        status,
        delivered,
        failed: status === 'FAILED_DELIVERY',
        cancelled: status === 'CANCELLED',
        driverId: driver.id,
        driverName: driver.name,
        pickupName: pickup.name,
        customerName: `Customer ${orderSeq % 500}`,
        deliveryAddress: `${area.name}, Riyadh`,
        deliveryLat: null,
        deliveryLng: null,
        distance,
        placedAt: placed.toISOString(),
        assignedAt: assignedAt.toISOString(),
        pickedUpAt: delivered || status === 'STARTED' ? pickedUpAt.toISOString() : null,
        deliveredAt: delivered ? deliveredAt.toISOString() : null,
        expectedAt: expectedAt.toISOString(),
        deliveryDurationMin: delivered
          ? Math.round((deliveredAt - pickedUpAt) / 60000)
          : null,
        totalDurationMin: delivered ? Math.round((deliveredAt - placed) / 60000) : null,
        onTime: delivered ? deliveredAt <= expectedAt : null,
        totalCost: +(subtotal + deliveryFee + tax + tip).toFixed(2),
        deliveryFee,
        tip,
        tax,
      });
    }
  }
  return orders;
}

function demoCarriers() {
  return DRIVERS.map((d, i) => ({
    id: d.id,
    name: d.name,
    phone: `+9665000000${d.id}`,
    email: null,
    isActive: true,
    isOnShift: i % 3 !== 2,
  }));
}

module.exports = { generateOrders, demoCarriers };
