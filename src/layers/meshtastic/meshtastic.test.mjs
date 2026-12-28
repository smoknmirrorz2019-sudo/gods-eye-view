import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MESHTASTIC_SAMPLE,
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
