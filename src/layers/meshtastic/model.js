import { msg } from '../../i18n/marker.js';
import { MESH_STATUSES } from './records.js';

/** Node colour by status (light, readable on both dark and light maps). */
export const MESH_STATUS_COLORS = Object.freeze({
  online: '#7fb69a',
  deployed: '#7cc4ec',
  offline: '#ef8f7d',
  planned: '#b8c2cc',
});

/** Legend labels, worded with `t()` where shown. */
export const MESH_STATUS_LABELS = Object.freeze({
  online: msg('Online'),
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
  details.push(
    t('Position: {lat}, {lon}', {
      lat: record.lat.toFixed(4),
      lon: record.lon.toFixed(4),
    }),
  );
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
