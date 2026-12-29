import { msg } from '../../i18n/marker.js';
import { MESH_STATUSES, precisionHalfCellM } from './records.js';

/** Node colour by status (light, readable on both dark and light maps). */
export const MESH_STATUS_COLORS = Object.freeze({
  online: '#7fb69a',
  recent: '#e3c26b',
  deployed: '#7cc4ec',
  offline: '#ef8f7d',
  planned: '#b8c2cc',
});

/** Legend labels, worded with `t()` where shown. */
export const MESH_STATUS_LABELS = Object.freeze({
  online: msg('Online'),
  recent: msg('Heard today'),
  deployed: msg('Deployed'),
  offline: msg('Offline'),
  planned: msg('Planned'),
});

/** Link colour by the pair's SNR (dB): good, fair, weak, unknown. */
export const MESH_LINK_COLORS = Object.freeze({
  good: '#7fb69a',
  fair: '#e3c26b',
  weak: '#ef8f7d',
  unknown: '#b8c2cc',
});

/** Hop-link range choices, km; the first default is 3 km. */
export const MESH_RANGE_CHOICES_KM = Object.freeze([1, 3, 5, 10]);
export const DEFAULT_RANGE_KM = 3;
/** Coverage ring radius choices, km. */
export const MESH_RING_CHOICES_KM = Object.freeze([0.5, 1, 2]);
export const DEFAULT_RING_KM = 1;
/** Links are only drawn among this many linkable nodes (pairs grow as n²). */
export const MAX_LINKED_NODES = 600;
/**
 * Above this many nodes in view, hop links, coverage rings and labels are
 * left off (they are worked out again, for the nodes in view, once the
 * camera settles on fewer).
 */
export const MESH_DETAIL_LIMIT = 500;

/** Quick region jumps for the worldwide feed, degrees. */
export const MESH_REGIONS = Object.freeze({
  'north-america': Object.freeze({
    label: msg('North America'),
    rect: Object.freeze({ west: -168, south: 7, east: -52, north: 72 }),
  }),
  europe: Object.freeze({
    label: msg('Europe'),
    rect: Object.freeze({ west: -25, south: 34, east: 45, north: 71 }),
  }),
  'asia-pacific': Object.freeze({
    label: msg('Asia-Pacific'),
    rect: Object.freeze({ west: 65, south: -48, east: 180, north: 55 }),
  }),
  world: Object.freeze({
    label: msg('World'),
    rect: Object.freeze({ west: -180, south: -60, east: 180, north: 75 }),
  }),
});

/** Whether a node lies in a degrees rectangle (one crossing 180° too). */
export function inRect(record, rect) {
  if (!rect) return true;
  if (record.lat < rect.south || record.lat > rect.north) return false;
  return rect.west <= rect.east
    ? record.lon >= rect.west && record.lon <= rect.east
    : record.lon >= rect.west || record.lon <= rect.east;
}

/**
 * The densest part of the nodes: the `cellDeg` grid cell holding the most,
 * padded by one cell on every side, as a degrees rectangle; null when empty.
 * @param {object[]} records
 */
export function densestRect(records, cellDeg = 4) {
  if (!records.length) return null;
  const counts = new Map();
  let best = null;
  let bestCount = 0;
  for (const r of records) {
    const key = `${Math.floor(r.lon / cellDeg)},${Math.floor(r.lat / cellDeg)}`;
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (n > bestCount) {
      bestCount = n;
      best = key;
    }
  }
  const [x, y] = best.split(',').map(Number);
  return {
    west: Math.max(-180, (x - 1) * cellDeg),
    south: Math.max(-85, (y - 1) * cellDeg),
    east: Math.min(180, (x + 2) * cellDeg),
    north: Math.min(85, (y + 2) * cellDeg),
  };
}

/** "±360 m", "±2.9 km": a precision's half-cell as text. */
export function precisionText(bits) {
  const m = precisionHalfCellM(bits);
  if (!(m > 0)) return null;
  if (m < 1000) return `±${Math.round(m / 10) * 10} m`;
  return `±${m < 10_000 ? (Math.round(m / 100) / 10).toFixed(1) : Math.round(m / 1000)} km`;
}

/**
 * Decimal places that never show a position finer than its precision cell
 * (full precision, or none given: 4).
 */
export function positionDecimals(bits) {
  if (!(bits >= 1 && bits < 32)) return 4;
  const cellDeg = 2 ** (32 - bits) / 1e7;
  return Math.max(0, Math.min(4, Math.floor(-Math.log10(cellDeg))));
}

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg) => (deg * Math.PI) / 180;

/** Great-circle distance in metres between two `{lat, lon}` in degrees. */
export function haversineM(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Whether a node takes part in hop links (online or deployed). */
export const isLinkable = (record) =>
  record?.status === 'online' || record?.status === 'deployed';

/** The SNR band of a link: the weaker end decides. */
export function linkBand(a, b) {
  const values = [a?.snr, b?.snr].filter(Number.isFinite);
  if (!values.length) return 'unknown';
  const snr = Math.min(...values);
  if (snr >= 5) return 'good';
  if (snr >= -5) return 'fair';
  return 'weak';
}

/**
 * Hop links: every pair of online/deployed nodes within `rangeM`, as
 * `{id, a, b, distanceM, band}`, nearest first per node, stable ids.
 * This is an estimate from distance alone, not a measured route.
 * @param {object[]} records
 * @param {number} rangeM
 */
export function meshLinks(records, rangeM) {
  if (!(rangeM > 0)) return [];
  const nodes = records.filter(isLinkable).slice(0, MAX_LINKED_NODES);
  const links = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      // Cheap reject before the trig: a degree of latitude is ~111 km.
      if (Math.abs(a.lat - b.lat) * 111_000 > rangeM) continue;
      const distanceM = haversineM(a, b);
      if (distanceM > rangeM) continue;
      const [first, second] = a.id < b.id ? [a, b] : [b, a];
      links.push({
        id: `${first.id}~${second.id}`,
        a: first,
        b: second,
        distanceM,
        band: linkBand(a, b),
      });
    }
  }
  return links;
}

/**
 * The bounding rectangle of the nodes (degrees), padded, or null.
 * @param {object[]} records
 */
export function meshBounds(records, padDeg = 0.01) {
  if (!records.length) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const r of records) {
    west = Math.min(west, r.lon);
    east = Math.max(east, r.lon);
    south = Math.min(south, r.lat);
    north = Math.max(north, r.lat);
  }
  return {
    west: Math.max(-180, west - padDeg),
    south: Math.max(-90, south - padDeg),
    east: Math.min(180, east + padDeg),
    north: Math.min(90, north + padDeg),
  };
}

/** Counts per status, every status present. */
export function statusCounts(records) {
  const counts = Object.fromEntries(MESH_STATUSES.map((s) => [s, 0]));
  for (const r of records) counts[r.status] = (counts[r.status] || 0) + 1;
  return counts;
}

/** `[r, g, b, a]` in 0..1 from `#rrggbb`. */
export function hexToRgba(hex, alpha = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return [1, 1, 1, alpha];
  const n = parseInt(m[1], 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
    alpha,
  ];
}

/**
 * A round node marker in the status colour with a small antenna glyph, as
 * an SVG data URL (rasterized large so it stays sharp).
 * @param {string} color
 */
export function meshMarkerImage(color) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 32 32">` +
    `<circle cx="16" cy="16" r="13" fill="${color}" stroke="#ffffff" stroke-width="2.5"/>` +
    `<path d="M16 23V12" stroke="#1d2a33" stroke-width="2.2" stroke-linecap="round"/>` +
    `<circle cx="16" cy="11" r="2.2" fill="#1d2a33"/>` +
    `<path d="M11 8.5a7 7 0 0 0 0 5M21 8.5a7 7 0 0 1 0 5" fill="none" stroke="#1d2a33" stroke-width="1.6" stroke-linecap="round"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Title and detail lines for a node's card. `t` is the translator, passed
 * in so this module stays free of the catalogs.
 * @param {object} record
 * @param {{t: Function}} text
 */
export function describeMeshNode(record, { t }) {
  const title = [t('Mesh node'), record.shortName, record.longName]
    .filter(Boolean)
    .join(' · ');
  const details = [
    t('Status: {value}', {
      value: t(MESH_STATUS_LABELS[record.status] || record.status),
    }),
    t('Node ID: {value}', { value: record.id }),
  ];
  if (record.hardware)
    details.push(t('Hardware: {value}', { value: record.hardware }));
  if (record.role) details.push(t('Role: {value}', { value: record.role }));
  if (Number.isFinite(record.batteryPct))
    details.push(
      record.batteryPct > 100
        ? t('Battery: external power')
        : t('Battery: {value}%', { value: String(record.batteryPct) }),
    );
  if (record.cluster)
    details.push(t('Cluster: {value}', { value: record.cluster }));
  if (Number.isFinite(record.snr))
    details.push(
      t('SNR: {value} dB', { value: String(Math.round(record.snr * 10) / 10) }),
    );
  if (Number.isFinite(record.altitudeM))
    details.push(
      t('Antenna height: {value} m', {
        value: String(Math.round(record.altitudeM)),
      }),
    );
  if (Number.isFinite(record.lastSeen))
    details.push(
      t('Last seen: {value}', {
        value: `${new Date(record.lastSeen).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      }),
    );
  const decimals = positionDecimals(record.precisionBits);
  details.push(
    t('Position: {lat}, {lon}', {
      lat: record.lat.toFixed(decimals),
      lon: record.lon.toFixed(decimals),
    }),
  );
  const shared = precisionText(record.precisionBits);
  if (shared) details.push(t('Position shown to {value}', { value: shared }));
  return { title, details };
}

/** A short age: "45 s", "12 min", "3 h", "2 d". */
export function shortAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}
