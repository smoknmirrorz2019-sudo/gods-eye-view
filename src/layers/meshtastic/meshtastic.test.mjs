import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MESHTASTIC_SAMPLE,
  MESH_DETAIL_LIMIT,
  MESH_REGIONS,
  MESH_WORLD_FEED_URL,
  densestRect,
  inRect,
  isMeshmapNetPayload,
  normalizeMeshmapNode,
  positionDecimals,
  precisionText,
  snapToPrecision,
  MESH_STATUS_COLORS,
  createMeshtasticEndpointSource,
  describeMeshNode,
  linkBand,
  meshBounds,
  meshLinks,
  normalizeEndpointUrl,
  normalizeMeshPayload,
  parseLastSeen,
  parseMeshText,
  statusCounts,
} from './index.js';

const NOW = Date.UTC(2026, 11, 28, 17, 0, 0);

test('the bundled sample has twelve fictional nodes and matches the docs copy', () => {
  const records = normalizeMeshPayload(MESHTASTIC_SAMPLE, { now: NOW });
  assert.equal(records.length, 12);
  assert.deepEqual(statusCounts(records), {
    online: 6,
    recent: 0,
    deployed: 2,
    offline: 2,
    planned: 2,
  });
  const docs = JSON.parse(
    readFileSync(
      new URL('../../../docs/meshtastic-sample.mesh.json', import.meta.url),
      'utf8',
    ),
  );
  assert.deepEqual(docs, JSON.parse(JSON.stringify(MESHTASTIC_SAMPLE)));
});

test('status colours are the agreed palette', () => {
  assert.deepEqual(MESH_STATUS_COLORS, {
    online: '#7fb69a',
    recent: '#e3c26b',
    deployed: '#7cc4ec',
    offline: '#ef8f7d',
    planned: '#b8c2cc',
  });
});

test('plain arrays, {nodes}, and meshmap-style objects all normalize', () => {
  const plain = normalizeMeshPayload(
    [{ id: 'a', lat: 43, lon: -87.9, status: 'UP', snr: '6.5' }],
    { now: NOW },
  );
  assert.equal(plain[0].status, 'online');
  assert.equal(plain[0].snr, 6.5);
  const wrapped = normalizeMeshPayload(
    { nodes: [{ node_id: 'b', latitude: 43, longitude: -87.9 }] },
    { now: NOW },
  );
  assert.equal(wrapped[0].id, 'b');
  assert.equal(wrapped[0].status, 'deployed');
  const meshmap = normalizeMeshPayload(
    {
      2662085204: {
        shortName: 'ABCD',
        hwModel: 'HELTEC_V3',
        latitudeI: 430000000,
        longitudeI: -879000000,
        lastSeen: NOW / 1000 - 60,
      },
      123: { shortName: 'NOFX', latitudeI: 0, longitudeI: 0 },
    },
    { now: NOW },
  );
  assert.equal(meshmap.length, 1);
  assert.equal(meshmap[0].id, '2662085204');
  assert.equal(meshmap[0].lat, 43);
  assert.equal(meshmap[0].status, 'online');
});

test('last seen accepts ISO, seconds and milliseconds; old nodes read offline', () => {
  assert.equal(
    parseLastSeen('2026-12-28T16:00:00Z'),
    Date.UTC(2026, 11, 28, 16),
  );
  assert.equal(parseLastSeen(1_766_937_600), 1_766_937_600_000);
  assert.equal(parseLastSeen(1_766_937_600_000), 1_766_937_600_000);
  const [old] = normalizeMeshPayload(
    [{ id: 'x', lat: 43, lon: -87, last_seen: NOW - 5 * 3600_000 }],
    { now: NOW },
  );
  assert.equal(old.status, 'offline');
});

test('bad input is refused with a readable error', () => {
  assert.throws(() => parseMeshText('nope'), /Not a JSON file/);
  assert.throws(() => parseMeshText('{"a": 1}'), /No Meshtastic nodes/);
  assert.equal(
    normalizeMeshPayload([{ id: 'far', lat: 120, lon: 0 }]).length,
    0,
  );
});

test('hop links join online/deployed nodes within range, coloured by the weaker SNR', () => {
  const records = normalizeMeshPayload(MESHTASTIC_SAMPLE, { now: NOW });
  const links = meshLinks(records, 3000);
  assert.ok(links.length > 0);
  for (const link of links) {
    assert.ok(link.distanceM <= 3000);
    assert.ok(['online', 'deployed'].includes(link.a.status));
    assert.ok(['online', 'deployed'].includes(link.b.status));
  }
  assert.equal(new Set(links.map((l) => l.id)).size, links.length);
  assert.ok(meshLinks(records, 10_000).length >= links.length);
  assert.equal(meshLinks(records, 0).length, 0);
  assert.equal(linkBand({ snr: 8 }, { snr: 6 }), 'good');
  assert.equal(linkBand({ snr: 8 }, { snr: -2 }), 'fair');
  assert.equal(linkBand({ snr: -8 }, { snr: 6 }), 'weak');
  assert.equal(linkBand({}, {}), 'unknown');
});

test('bounds and card text', () => {
  const records = normalizeMeshPayload(MESHTASTIC_SAMPLE, { now: NOW });
  const rect = meshBounds(records);
  assert.ok(rect.west < -87.93 && rect.east > -87.91);
  assert.ok(rect.south < 42.995 && rect.north > 43.024);
  const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);
  const card = describeMeshNode(records[0], { t, now: NOW });
  assert.match(card.title, /KOSC/);
  assert.ok(card.details.some((line) => line.startsWith('Hardware: RAK4631')));
  assert.ok(card.details.some((line) => line.startsWith('Status: Online')));
});

test('endpoint URLs: http(s) only, no credentials; the source parses the body', async () => {
  assert.equal(normalizeEndpointUrl('ftp://x'), null);
  assert.equal(normalizeEndpointUrl('https://u:p@example.org/n.json'), null);
  assert.equal(
    normalizeEndpointUrl(' https://example.org/nodes.json '),
    'https://example.org/nodes.json',
  );
  const body = JSON.stringify([{ id: 'n1', lat: 43, lon: -87.9 }]);
  const source = createMeshtasticEndpointSource({
    now: () => NOW,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://example.org/nodes.json');
      assert.equal(init.credentials, 'omit');
      return new Response(body, { status: 200 });
    },
  });
  const snap = await source.getSnapshot({
    url: 'https://example.org/nodes.json',
  });
  assert.equal(snap.records.length, 1);
  assert.equal(snap.fetchedAt, NOW);
});

test('the layer draws the sample on enable, links and rings follow params, files replace it', async () => {
  const { bindFakeDraw } = await import('../../testSupport/fakeDrawPort.mjs');
  const { createMeshtasticLayer } = await import('./index.js');
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const labels = [];
  const layer = createMeshtasticLayer({
    overlayHost: {
      setEntries: (source, entries) => labels.push([source, entries]),
      setVisible() {},
    },
    input: () => null,
    now: () => NOW,
  });
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.enable();
  const markers = draw.find('meshtastic-mesh:markers');
  const links = draw.find('meshtastic-mesh:links');
  const rings = draw.find('meshtastic-mesh:rings');
  assert.equal(markers.items.size, 12);
  assert.ok(links.items.size > 0);
  assert.equal(rings.items.size, 0);
  assert.equal(layer.getStats().count, 12);
  const lastLabels = labels.filter(([s]) => s === 'meshtastic-labels').at(-1);
  assert.equal(lastLabels[1].length, 12);

  layer.setParams({ rings: true, rangeKm: 1 });
  assert.equal(rings.items.size, 12);
  const oneKm = links.items.size;
  layer.setParams({ rangeKm: 10 });
  assert.ok(links.items.size >= oneKm);
  assert.deepEqual(layer.getParams(), { rangeKm: 10, rings: true, ringKm: 1 });

  const row = layer.getRowControls();
  assert.ok(row.chips.some((chip) => chip.id === 'fly'));
  assert.equal(row.legend.length, 4);

  const count = layer.loadText(
    JSON.stringify([{ id: 'n1', lat: 43.01, lon: -87.92, status: 'online' }]),
    'club.mesh.json',
  );
  assert.equal(count, 1);
  assert.equal(markers.items.size, 1);
  assert.match(layer.getRowControls().info, /club\.mesh\.json/);
  // Updates never fetch without an endpoint.
  assert.equal(await layer.update(), true);
  layer.destroy();
});

// ---- World live (meshmap.net) ---------------------------------------------

/** 50 real nodes from https://meshmap.net/nodes.json (2026-12-29), names replaced. */
const MESHMAP_FIXTURE = JSON.parse(
  readFileSync(
    new URL('./fixtures/meshmap-nodes.sample.json', import.meta.url),
    'utf8',
  ),
);
/** When the fixture was fetched (epoch seconds 1798549940). */
const MESHMAP_NOW = 1_798_549_940_000;

test('meshmap.net nodes.json is recognised and adapted', () => {
  assert.ok(isMeshmapNetPayload(MESHMAP_FIXTURE));
  assert.ok(!isMeshmapNetPayload(MESHTASTIC_SAMPLE));
  const records = parseMeshText(JSON.stringify(MESHMAP_FIXTURE), {
    now: MESHMAP_NOW,
  });
  assert.equal(records.length, 50);
  const counts = statusCounts(records);
  assert.equal(counts.online, 25);
  assert.equal(counts.recent, 25);
  assert.equal(counts.offline, 0);
  for (const r of records) {
    assert.match(r.id, /^![0-9a-f]{8}$/);
    assert.ok(r.lat >= -90 && r.lat <= 90 && r.lon >= -180 && r.lon <= 180);
    assert.ok(r.precisionBits >= 10 && r.precisionBits <= 16);
    assert.ok(Number.isFinite(r.lastSeen) && r.lastSeen <= MESHMAP_NOW);
    assert.equal(r.altitudeM, null);
  }
  // A day later every one of them is offline.
  const later = parseMeshText(JSON.stringify(MESHMAP_FIXTURE), {
    now: MESHMAP_NOW + 2 * 86_400_000,
  });
  assert.equal(statusCounts(later).offline, 50);
});

test('meshmap nodes: id, last heard from the newest seenBy, role, battery', () => {
  const r = normalizeMeshmapNode(
    '2662085204',
    {
      shortName: 'ABCD',
      longName: 'Hilltop',
      hwModel: 'RAK4631',
      role: 'ROUTER',
      latitude: 430_389_000,
      longitude: -879_065_000,
      precision: 13,
      batteryLevel: 101,
      seenBy: {
        'msh/US/a': MESHMAP_NOW / 1000 - 7200,
        'msh/US/b': MESHMAP_NOW / 1000 - 600,
      },
    },
    MESHMAP_NOW,
  );
  assert.equal(r.id, '!9eac3254');
  assert.equal(r.status, 'online');
  assert.equal(r.lastSeen, MESHMAP_NOW - 600_000);
  assert.equal(r.role, 'ROUTER');
  assert.equal(r.batteryPct, 101);
  assert.equal(r.hardware, 'RAK4631');
  const stale = normalizeMeshmapNode(
    '1',
    {
      latitude: 430_389_000,
      longitude: -879_065_000,
      seenBy: { x: MESHMAP_NOW / 1000 - 3 * 3600 },
    },
    MESHMAP_NOW,
  );
  assert.equal(stale.status, 'recent');
  assert.equal(
    normalizeMeshmapNode(
      '2',
      { latitude: 0, longitude: 0, seenBy: {} },
      MESHMAP_NOW,
    ),
    null,
  );
  assert.equal(normalizeMeshmapNode('3', { seenBy: {} }, MESHMAP_NOW), null);
});

test('positions are never finer than the node shares, nor than 16 bits', () => {
  // 13 bits: a ~5.8 km cell, centred.
  const lat = snapToPrecision(430_389_000, 13);
  const step = 2 ** 19 / 1e7;
  assert.ok(Math.abs(lat - 43.0389) <= step / 2 + 1e-9);
  assert.equal(
    snapToPrecision(snapToPrecision(430_389_000, 13) * 1e7, 13),
    lat,
  );
  // Negative coordinates snap the same way the firmware's mask does.
  const lon = snapToPrecision(-879_065_000, 13);
  assert.ok(Math.abs(lon - -87.9065) <= step / 2 + 1e-9);
  // A full-precision node is rounded to 16 bits.
  const exact = normalizeMeshmapNode(
    '4',
    {
      latitude: 430_389_123,
      longitude: -879_065_456,
      precision: 32,
      seenBy: {},
    },
    MESHMAP_NOW,
  );
  assert.equal(exact.precisionBits, 16);
  assert.notEqual(exact.lat, 43.0389123);
  assert.ok(Math.abs(exact.lat - 43.0389123) <= 2 ** 16 / 1e7 / 2 + 1e-9);
  assert.equal(precisionText(13), '±2.9 km');
  assert.equal(precisionText(16), '±360 m');
  assert.equal(positionDecimals(13), 1);
  assert.equal(positionDecimals(16), 2);
  assert.equal(positionDecimals(undefined), 4);
  const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);
  const card = describeMeshNode(exact, { t });
  assert.ok(card.details.includes('Position: 43.04, -87.91'));
  assert.ok(card.details.includes('Position shown to ±360 m'));
});

test('densest region and region rectangles', () => {
  const records = [
    ...Array.from({ length: 30 }, (_, i) => ({ lat: 52 + i * 0.01, lon: 5 })),
    { lat: 43, lon: -88 },
  ];
  const rect = densestRect(records);
  assert.ok(inRect({ lat: 52.1, lon: 5 }, rect));
  assert.ok(!inRect({ lat: 43, lon: -88 }, rect));
  assert.ok(inRect({ lat: 43, lon: -88 }, MESH_REGIONS['north-america'].rect));
  assert.ok(
    inRect(
      { lat: 1, lon: 179 },
      { west: 170, south: -5, east: -170, north: 5 },
    ),
  );
  assert.equal(densestRect([]), null);
});

test('endpoint accepts the World live preset path', async () => {
  assert.equal(MESH_WORLD_FEED_URL, '/meshfeed/meshmap');
  assert.equal(
    normalizeEndpointUrl(' /meshfeed/meshmap '),
    '/meshfeed/meshmap',
  );
  assert.equal(normalizeEndpointUrl('//evil.example/x'), null);
  const body = JSON.stringify(MESHMAP_FIXTURE);
  const source = createMeshtasticEndpointSource({
    now: () => MESHMAP_NOW,
    fetchImpl: async (url) => {
      assert.equal(url, '/meshfeed/meshmap');
      return new Response(body, { status: 200 });
    },
  });
  const snap = await source.getSnapshot({ url: MESH_WORLD_FEED_URL });
  assert.equal(snap.records.length, 50);
});

test('World live: dense points, detail off above the limit, polite polling, last data kept on failure', async () => {
  const { bindFakeDraw } = await import('../../testSupport/fakeDrawPort.mjs');
  const { createMeshtasticLayer } = await import('./index.js');
  // A dense world: the fixture repeated, nudged apart, past the detail limit.
  const big = {};
  let n = 1;
  for (let copy = 0; copy < 12; copy++)
    for (const node of Object.values(MESHMAP_FIXTURE))
      big[String(n++)] = {
        ...node,
        latitude: node.latitude + copy * 2_000_000,
      };
  assert.ok(n - 1 > MESH_DETAIL_LIMIT);
  let clock = MESHMAP_NOW;
  let calls = 0;
  let fail = false;
  const stored = [];
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const layer = createMeshtasticLayer({
    overlayHost: { setEntries() {}, setVisible() {} },
    input: () => null,
    now: () => clock,
    storeEndpoint: (url) => stored.push(url),
    endpointSource: createMeshtasticEndpointSource({
      now: () => clock,
      fetchImpl: async (url) => {
        calls++;
        assert.equal(url, MESH_WORLD_FEED_URL);
        if (fail) return new Response('{}', { status: 502 });
        return new Response(JSON.stringify(big), { status: 200 });
      },
    }),
  });
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.enable();
  assert.equal(draw.find('meshtastic-mesh:markers').items.size, 12);
  await layer.chooseWorld();
  assert.deepEqual(stored, [MESH_WORLD_FEED_URL]);
  const points = draw.find('meshtastic-mesh:points');
  assert.equal(points.items.size, n - 1);
  assert.equal(draw.find('meshtastic-mesh:markers').items.size, 0);
  assert.equal(draw.find('meshtastic-mesh:links').items.size, 0);
  layer.setParams({ rings: true });
  assert.equal(draw.find('meshtastic-mesh:rings').items.size, 0);
  const row = layer.getRowControls();
  assert.match(row.info, /World live/);
  assert.match(row.info, /Zoom in for links/);
  assert.match(row.infoTitle, /meshmap\.net/);
  assert.deepEqual(
    row.legend.map((l) => l.count),
    [n - 1 - row.legend[1].count, row.legend[1].count, 0],
  );
  assert.ok(row.chips.some((c) => c.id === 'region-europe'));
  assert.ok(row.chips.find((c) => c.id === 'world').active);

  // Within five minutes nothing is fetched again.
  clock += 60_000;
  await layer.update();
  assert.equal(calls, 1);
  // After five minutes a failure keeps the nodes and says so.
  clock += 5 * 60_000;
  fail = true;
  assert.equal(await layer.update(), false);
  assert.equal(calls, 2);
  assert.equal(points.items.size, n - 1);
  assert.equal(layer.getStats().stale, true);
  assert.match(layer.getStats().error, /World feed unavailable/);

  // Sample brings back the twelve icons and forgets the world choice.
  layer
    .getRowControls()
    .chips.find((c) => c.id === 'sample')
    .onClick();
  assert.equal(stored.at(-1), null);
  assert.equal(draw.find('meshtastic-mesh:markers').items.size, 12);
  assert.equal(points.items.size, 0);
  // Share params are unchanged by the feed.
  assert.deepEqual(Object.keys(layer.getParams()), [
    'rangeKm',
    'rings',
    'ringKm',
  ]);
  layer.destroy();
});

test('World live: clicking a dense node opens its card, also from a near miss', async () => {
  const { bindFakeDraw } = await import('../../testSupport/fakeDrawPort.mjs');
  const { createMeshtasticLayer } = await import('./index.js');
  const picking = await import('../../data/pickRegistry.js');
  // Past the detail limit, so every node is a plain point.
  const big = {};
  let n = 1;
  for (let copy = 0; copy < 12; copy++)
    for (const node of Object.values(MESHMAP_FIXTURE))
      big[String(0x92540000 + n++)] = {
        ...node,
        latitude: node.latitude + copy * 2_000_000,
      };
  let onClick = null;
  const cards = [];
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const layer = createMeshtasticLayer({
    overlayHost: {
      setEntries: (source, entries) => {
        if (source === 'meshtastic-card') cards.push(entries);
      },
      setVisible() {},
    },
    picking,
    pointer: { isPointerFree: () => true },
    input: () => ({
      onClick: (fn) => {
        onClick = fn;
        return () => (onClick = null);
      },
    }),
    now: () => MESHMAP_NOW,
    endpointSource: createMeshtasticEndpointSource({
      now: () => MESHMAP_NOW,
      fetchImpl: async () => new Response(JSON.stringify(big), { status: 200 }),
    }),
  });
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.enable();
  await layer.chooseWorld();
  assert.ok(onClick, 'click handler installed');
  const points = draw.find('meshtastic-mesh:points');
  assert.equal(points.items.size, n - 1);
  const pickId = [...points.items.keys()][7];
  assert.match(pickId, /^meshtastic:![0-9a-f]{8}$/);
  const nodeId = pickId.slice('meshtastic:'.length);
  const click = ({ top = null, near = null } = {}) => ({
    screenPosition: { x: 10, y: 10 },
    topHit: top,
    windowHit: () => ({
      id: near,
      drawHit: near ? { set: 'meshtastic-mesh:points', id: near } : null,
      surface: !near,
    }),
  });

  // The exact pick of the point.
  onClick(click({ top: { set: 'meshtastic-mesh:points', id: pickId } }));
  assert.equal(cards.at(-1).length, 1);
  assert.equal(cards.at(-1)[0].id, `meshtastic-card:${nodeId}`);
  assert.equal(layer.recordIdForPick(pickId), nodeId);

  // A click a few pixels off the point (the exact pick finds only the map)
  // still opens that node's card: the real-browser bug.
  onClick(click());
  assert.equal(cards.at(-1).length, 0, 'open map lets go');
  onClick(click({ near: pickId }));
  assert.equal(cards.at(-1).length, 1);
  assert.equal(cards.at(-1)[0].id, `meshtastic-card:${nodeId}`);

  // Another layer's item near the click is not ours, and not empty map.
  onClick(click({ near: 'flight:abc' }));
  assert.equal(cards.at(-1).length, 0);
  layer.destroy();
  assert.equal(onClick, null);
});
