/**
 * Meshtastic Mesh records: one normalized record per LoRa node.
 *
 * Accepts the shapes a community mesh map is usually kept in, all as plain
 * JSON the person loads or points the layer at:
 *
 * - GeoJSON: a FeatureCollection of Point features whose properties carry
 *   the node's fields (`id`, `short_name`, `hardware`, `cluster`, `status`,
 *   `altitude_m`, `snr`, `last_seen`); the point's coordinates are the
 *   position (a third coordinate is read as `altitude_m` when the property
 *   is absent).
 * - A plain array of node objects, or `{ nodes: [...] }`, with `lat`/`lon`
 *   (or `latitude`/`longitude`) on each node.
 * - A meshmap-style object keyed by node id, whose values carry
 *   `latitude`/`longitude` in degrees or `latitudeI`/`longitudeI` (degrees
 *   times 1e7, as Meshtastic's position packets do), `shortName`,
 *   `longName`, `hwModel`, `altitude`, `snr` and `lastSeen` / `last_heard`.
 *
 * Nodes only: no person, owner or contact field is ever read or kept.
 */

/** The node states the layer draws, in legend order. */
export const MESH_STATUSES = Object.freeze([
  'online',
  'deployed',
  'offline',
  'planned',
]);

/** At most this many nodes are kept from one file or endpoint. */
export const MAX_MESH_NODES = 5000;

const STATUS_ALIASES = Object.freeze({
  online: 'online',
  up: 'online',
  active: 'online',
  live: 'online',
  deployed: 'deployed',
  installed: 'deployed',
  offline: 'offline',
  down: 'offline',
  inactive: 'offline',
  planned: 'planned',
  proposed: 'planned',
  candidate: 'planned',
});

/** A node is reported online when heard within this long, if no status is given. */
export const ONLINE_WINDOW_MS = 2 * 60 * 60 * 1000;

const text = (value, max = 80) => {
  if (typeof value === 'number' && Number.isFinite(value))
    value = String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

const num = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Epoch milliseconds from an ISO string, epoch seconds or epoch ms, or null.
 * @param {unknown} value
 * @returns {number|null}
 */
export function parseLastSeen(value) {
  if (
    typeof value === 'string' &&
    value.trim() &&
    !/^\d+(\.\d+)?$/.test(value.trim())
  ) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  const n = num(value);
  if (n === null || n <= 0) return null;
  // Seconds until the year 2286; anything larger is already milliseconds.
  return n < 1e10 ? Math.round(n * 1000) : Math.round(n);
}

/**
 * The record's status: the one given (aliases folded), else online when
 * heard within the window, offline when heard before it, else deployed.
 */
export function normalizeStatus(value, lastSeen, now = Date.now()) {
  const given =
    typeof value === 'string'
      ? STATUS_ALIASES[value.trim().toLowerCase()]
      : null;
  if (given) return given;
  if (Number.isFinite(lastSeen))
    return now - lastSeen <= ONLINE_WINDOW_MS ? 'online' : 'offline';
  return 'deployed';
}

function coordinate(raw, degreesKeys, scaledKeys) {
  for (const key of degreesKeys) {
    const v = num(raw?.[key]);
    if (v !== null) return v;
  }
  for (const key of scaledKeys) {
    const v = num(raw?.[key]);
    if (v !== null) return v / 1e7;
  }
  return null;
}

/**
 * One node from a plain object, or null when it has no usable position.
 * @param {object} raw
 * @param {string|null} fallbackId Used when the node names no id.
 * @param {number} now
 */
export function normalizeMeshNode(raw, fallbackId = null, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const position =
    raw.position && typeof raw.position === 'object' ? raw.position : null;
  const lat =
    coordinate(raw, ['lat', 'latitude'], ['latitudeI', 'latitude_i']) ??
    coordinate(position, ['lat', 'latitude'], ['latitudeI', 'latitude_i']);
  const lon =
    coordinate(
      raw,
      ['lon', 'lng', 'longitude'],
      ['longitudeI', 'longitude_i'],
    ) ??
    coordinate(
      position,
      ['lon', 'lng', 'longitude'],
      ['longitudeI', 'longitude_i'],
    );
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  // Meshtastic reports a missing fix as 0, 0.
  if (lat === 0 && lon === 0) return null;
  const id = text(
    raw.id ?? raw.node_id ?? raw.nodeId ?? raw.num ?? fallbackId,
    64,
  );
  if (!id) return null;
  const lastSeen = parseLastSeen(
    raw.last_seen ??
      raw.lastSeen ??
      raw.last_heard ??
      raw.lastHeard ??
      raw.updated_at,
  );
  const altitude = num(raw.altitude_m ?? raw.altitude ?? position?.altitude);
  const snr = num(raw.snr ?? raw.SNR);
  return {
    id,
    shortName:
      text(raw.short_name ?? raw.shortName ?? raw.name, 16) || id.slice(-4),
    longName: text(raw.long_name ?? raw.longName, 60),
    hardware: text(raw.hardware ?? raw.hwModel ?? raw.hw_model, 40),
    cluster: text(raw.cluster ?? raw.group, 40),
    status: normalizeStatus(raw.status, lastSeen, now),
    lat,
    lon,
    altitudeM:
      altitude !== null && altitude > -500 && altitude < 9000 ? altitude : null,
    snr: snr !== null && snr > -40 && snr < 40 ? snr : null,
    lastSeen,
  };
}

function fromFeature(feature, index, now) {
  if (!feature || feature.type !== 'Feature') return null;
  const geometry = feature.geometry;
  if (geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates))
    return null;
  const [lon, lat, alt] = geometry.coordinates;
  const props =
    feature.properties && typeof feature.properties === 'object'
      ? feature.properties
      : {};
  return normalizeMeshNode(
    {
      ...props,
      lat,
      lon,
      altitude_m: props.altitude_m ?? props.altitude ?? alt,
      id: props.id ?? feature.id,
    },
    `node-${index + 1}`,
    now,
  );
}

/**
 * Every usable node in a parsed JSON payload, de-duplicated by id (the
 * last one wins), at most `MAX_MESH_NODES`. Null when the payload is none
 * of the accepted shapes.
 * @param {unknown} payload
 * @param {{now?: number}} [options]
 * @returns {object[]|null}
 */
export function normalizeMeshPayload(payload, { now = Date.now() } = {}) {
  let records;
  if (Array.isArray(payload)) {
    records = payload.map((node, i) =>
      normalizeMeshNode(node, `node-${i + 1}`, now),
    );
  } else if (payload && typeof payload === 'object') {
    if (
      payload.type === 'FeatureCollection' &&
      Array.isArray(payload.features)
    ) {
      records = payload.features.map((f, i) => fromFeature(f, i, now));
    } else if (payload.type === 'Feature') {
      records = [fromFeature(payload, 0, now)];
    } else if (Array.isArray(payload.nodes)) {
      records = payload.nodes.map((node, i) =>
        normalizeMeshNode(node, `node-${i + 1}`, now),
      );
    } else {
      // A meshmap-style map keyed by node id.
      const source =
        payload.nodes && typeof payload.nodes === 'object'
          ? payload.nodes
          : payload;
      records = Object.entries(source).map(([key, node]) =>
        node && typeof node === 'object'
          ? normalizeMeshNode(node, key, now)
          : null,
      );
      if (!records.some(Boolean)) return null;
    }
  } else {
    return null;
  }
  const byId = new Map();
  for (const record of records) {
    if (!record) continue;
    byId.set(record.id, record);
    if (byId.size >= MAX_MESH_NODES) break;
  }
  return [...byId.values()];
}

/**
 * Parse JSON text into records; throws with a readable message.
 * @param {string} body
 * @param {{now?: number}} [options]
 */
export function parseMeshText(body, options) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error('Not a JSON file');
  }
  const records = normalizeMeshPayload(payload, options);
  if (!records) throw new Error('No Meshtastic nodes found');
  return records;
}
