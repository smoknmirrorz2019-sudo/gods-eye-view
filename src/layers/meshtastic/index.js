import { formatNumber, t } from '../../i18n/index.js';
import { msg } from '../../i18n/marker.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { announceNavigationAuthority } from '../../navigationPolicy.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import { ambientLabelEntry } from '../../data/ambientLabelOverlay.js';
import { createHorizonCull } from '../../render/horizonCull.js';
import {
  MESH_STATUSES,
  normalizeMeshPayload,
  parseMeshText,
} from './records.js';
import {
  DEFAULT_RANGE_KM,
  DEFAULT_RING_KM,
  MESH_LINK_COLORS,
  MESH_RANGE_CHOICES_KM,
  MESH_RING_CHOICES_KM,
  MESH_STATUS_COLORS,
  MESH_STATUS_LABELS,
  describeMeshNode,
  hexToRgba,
  meshBounds,
  meshLinks,
  meshMarkerImage,
  statusCounts,
} from './model.js';
import { MESHTASTIC_SAMPLE } from './sampleNodes.js';
import {
  createMeshtasticEndpointSource,
  normalizeEndpointUrl,
} from './source.js';
export * from './records.js';
export * from './model.js';
export * from './source.js';
export { MESHTASTIC_SAMPLE } from './sampleNodes.js';

export const MESHTASTIC_LAYER_ID = 'meshtastic-mesh';
const LABEL_SOURCE_ID = 'meshtastic-labels';
const CARD_SOURCE_ID = 'meshtastic-card';
const PICK_PREFIX = 'meshtastic:';
/** Endpoint poll interval (the layer manager's refresh tick). */
export const MESH_POLL_MS = 60_000;
const MARKER_PX = 22;
const LABEL_COHORT_LIMIT = 200;

const MODE_TEXT = Object.freeze({
  sample: msg('Sample mesh (fictional)'),
  file: msg('File: {name}'),
  url: msg('Endpoint: {host}'),
});

/**
 * Meshtastic Mesh: community LoRa nodes from a file the person loads, an
 * endpoint they enter, or the bundled fictional sample. Nodes are coloured
 * by status; estimated hop links join online and deployed nodes within a
 * range, coloured by SNR; optional coverage rings show a nominal radius.
 * Nodes only: nothing here tracks people.
 *
 * Host hooks (all optional; the application passes them, see
 * src/app/layers/meshtastic.js):
 * - `pickFile()`: resolves `{name, text}` for a file the person chose, or null.
 * - `promptEndpoint(current)`: resolves the URL entered, '' to clear, null to cancel.
 * - `storeEndpoint(url|null)`: remembers the endpoint on this device.
 * - `initialEndpoint`: a remembered endpoint.
 */
export function createMeshtasticLayer({
  overlayHost = null,
  picking = null,
  pointer = null,
  endpointSource = createMeshtasticEndpointSource(),
  pickFile = null,
  promptEndpoint = null,
  storeEndpoint = null,
  initialEndpoint = null,
  sample = MESHTASTIC_SAMPLE,
  now = () => Date.now(),
  input = (viewer) => inputFor(viewer),
} = {}) {
  let _viewer = null;
  let _enabled = false;
  let _panel = null;
  let _markers = null;
  let _links = null;
  let _rings = null;
  let _records = new Map();
  let _pins = [];
  let _linkCount = 0;
  let _mode = 'sample';
  let _fileName = null;
  let _url = normalizeEndpointUrl(initialEndpoint);
  if (_url) _mode = 'url';
  let _fetchedAt = null;
  let _stale = false;
  let _lastError = null;
  let _request = null;
  let _busy = false;
  let _clickHandler = null;
  let _selectedId = null;
  let _rangeKm = DEFAULT_RANGE_KM;
  let _showRings = false;
  let _ringKm = DEFAULT_RING_KM;
  let _flyOnLoad = false;
  const _images = Object.fromEntries(
    MESH_STATUSES.map((s) => [s, meshMarkerImage(MESH_STATUS_COLORS[s])]),
  );

  const render = () => {
    if (_viewer) findFrame(_viewer)?.requestRender(MESHTASTIC_LAYER_ID);
  };
  const notifyRow = () => _panel?.invalidate();
  const canSelect = () => Boolean(overlayHost && picking);
  const records = () => [..._records.values()];

  const horizon = createHorizonCull({
    getViewer: () => _viewer,
    items: () => _pins,
    onChange: (changed) => {
      const items = (changed?.length ? changed : _pins).map((pin) => pin.item);
      _markers?.upsert(items);
      render();
    },
  });

  // ---- drawing -----------------------------------------------------------
  function markerItem(record) {
    const hasHeight = Number.isFinite(record.altitudeM) && record.altitudeM > 0;
    return {
      id: `${PICK_PREFIX}${record.id}`,
      pos: fromDegrees(
        record.lon,
        record.lat,
        hasHeight ? record.altitudeM : 0,
      ),
      image: _images[record.status] || _images.planned,
      size: [MARKER_PX, MARKER_PX],
      // Antenna height above the ground when given, else on the ground.
      height: hasHeight ? 'relativeGround' : 'clampGround',
      disableDepthTest: Number.POSITIVE_INFINITY,
      show: true,
    };
  }

  function drawLinks() {
    if (!_links) return;
    const links = meshLinks(records(), _rangeKm * 1000);
    _linkCount = links.length;
    _links.set(
      links.map((link) => ({
        id: `${PICK_PREFIX}link:${link.id}`,
        positions: [
          fromDegrees(link.a.lon, link.a.lat),
          fromDegrees(link.b.lon, link.b.lat),
        ],
        widthPx: 2,
        mode: 'draped',
        style: {
          kind: 'solid',
          color: hexToRgba(MESH_LINK_COLORS[link.band], 0.85),
        },
        pickable: false,
      })),
    );
  }

  function drawRings() {
    if (!_rings) return;
    if (!_showRings) {
      _rings.set([]);
      return;
    }
    const radius = _ringKm * 1000;
    _rings.set(
      records().map((record) => {
        const color =
          MESH_STATUS_COLORS[record.status] || MESH_STATUS_COLORS.planned;
        return {
          id: `${PICK_PREFIX}ring:${record.id}`,
          geometry: {
            kind: 'ellipse',
            center: { lon: record.lon, lat: record.lat },
            semiMajor: radius,
            semiMinor: radius,
          },
          fill: hexToRgba(color, record.status === 'offline' ? 0.06 : 0.12),
          outline: hexToRgba(color, 0.55),
          outlineWidth: 1.5,
          height: 'clampGround',
          pickable: false,
        };
      }),
    );
  }

  function publishLabels() {
    if (!overlayHost) return;
    const entries = _enabled
      ? _pins.slice(0, LABEL_COHORT_LIMIT).map((pin) =>
          ambientLabelEntry({
            id: `meshtastic-label:${pin.record.id}`,
            position: pin.position,
            title: pin.record.shortName,
            accent: MESH_STATUS_COLORS[pin.record.status],
            // Online first when labels collide.
            priority: 4 - MESH_STATUSES.indexOf(pin.record.status),
            gapPx: 13,
          }),
        )
      : [];
    overlayHost.setEntries(LABEL_SOURCE_ID, entries, {
      cohortLimit: LABEL_COHORT_LIMIT,
      collisionCapacity: LABEL_COHORT_LIMIT,
      moving: false,
    });
    overlayHost.setVisible(LABEL_SOURCE_ID, _enabled);
  }

  function rebuild(list) {
    _records = new Map(list.map((record) => [record.id, record]));
    _pins = list.map((record) => {
      const item = markerItem(record);
      return {
        item,
        record,
        position: item.pos,
        inFront: true,
        get show() {
          return this.inFront;
        },
        set show(value) {
          if (this.inFront === value) return;
          this.inFront = value;
          this.item = { ...this.item, show: value };
        },
      };
    });
    _markers?.set(_pins.map((pin) => pin.item));
    if (_enabled) horizon.update();
    drawLinks();
    drawRings();
    publishLabels();
    if (_selectedId && !_records.has(_selectedId)) clearSelection();
    else if (_selectedId) publishCard();
    if (_flyOnLoad && _enabled && list.length) {
      _flyOnLoad = false;
      flyToMesh();
    }
    notifyRow();
    render();
  }

  // ---- selection card ----------------------------------------------------
  function publishCard() {
    if (!canSelect()) return;
    const record = _selectedId ? _records.get(_selectedId) : null;
    if (!record) {
      clearSelection();
      return;
    }
    const { title, details } = describeMeshNode(record, { t });
    const card = selectedCard({
      id: `meshtastic-card:${record.id}`,
      title,
      details,
      accent: MESH_STATUS_COLORS[record.status],
      position:
        _pins.find((pin) => pin.record.id === record.id)?.position ??
        fromDegrees(record.lon, record.lat),
    });
    overlayHost.setEntries(
      CARD_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(CARD_SOURCE_ID, true);
  }

  function clearSelection() {
    _selectedId = null;
    overlayHost?.setEntries(CARD_SOURCE_ID, [], SELECTED_CARD_SOURCE_OPTIONS);
  }

  function pickedRecordId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    const id = pickId.slice(PICK_PREFIX.length);
    return _records.has(id) ? id : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickHandler || !_viewer) return;
    picking.registerPickOwner(
      MESHTASTIC_LAYER_ID,
      (pickedId) =>
        typeof pickedId === 'string' && pickedId.startsWith(PICK_PREFIX),
    );
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickHandler = clicks.onClick((click) => {
      if (pointer && !pointer.isPointerFree()) return;
      // A card or label painted on top takes the click.
      if (picking.clickCard(click)) return;
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedRecordId(pickId);
      if (id) {
        _selectedId = id;
        publishCard();
        render();
        return;
      }
      if (pickId && picking.isOwnedByOtherLayer(MESHTASTIC_LAYER_ID, pickId))
        return;
      if (_selectedId) {
        clearSelection();
        render();
      }
    });
  }

  function removeClickHandler() {
    _clickHandler?.();
    _clickHandler = null;
    picking?.unregisterPickOwner(MESHTASTIC_LAYER_ID);
  }

  // ---- data --------------------------------------------------------------
  function loadSample() {
    _request?.abort();
    _mode = 'sample';
    _fileName = null;
    _lastError = null;
    _stale = false;
    _fetchedAt = now();
    rebuild(normalizeMeshPayload(sample, { now: now() }) || []);
  }

  /**
   * Show the nodes in a JSON/GeoJSON text the person gave (picked or
   * dropped). Returns the number of nodes, or throws a readable error.
   */
  function loadText(body, name = 'mesh.json') {
    const list = parseMeshText(body, { now: now() });
    _request?.abort();
    _mode = 'file';
    _fileName = String(name).slice(0, 80);
    _lastError = null;
    _stale = false;
    _fetchedAt = now();
    _flyOnLoad = true;
    rebuild(list);
    return list.length;
  }

  async function chooseFile() {
    if (typeof pickFile !== 'function' || _busy) return;
    _busy = true;
    notifyRow();
    try {
      const file = await pickFile();
      if (file && typeof file.text === 'string') loadText(file.text, file.name);
    } catch (error) {
      _lastError = error?.message || msg('Could not read that file');
    } finally {
      _busy = false;
      notifyRow();
    }
  }

  async function chooseEndpoint() {
    if (typeof promptEndpoint !== 'function' || _busy) return;
    const entered = await promptEndpoint(_url || '');
    if (entered === null || entered === undefined) return;
    if (entered === '') {
      _url = null;
      storeEndpoint?.(null);
      loadSample();
      return;
    }
    const url = normalizeEndpointUrl(entered);
    if (!url) {
      _lastError = msg('Not an http(s) URL');
      notifyRow();
      return;
    }
    _url = url;
    storeEndpoint?.(url);
    _mode = 'url';
    _flyOnLoad = true;
    await layer.update();
  }

  function flyToMesh() {
    const camera = _viewer ? findCamera(_viewer) : null;
    const rect = meshBounds(records());
    if (!camera || !rect) return false;
    announceNavigationAuthority('meshtastic-fly-to-mesh');
    camera.flyTo({ rect }, { durationS: 2 });
    return true;
  }

  function modeText() {
    if (_mode === 'file') return t(MODE_TEXT.file, { name: _fileName || '' });
    if (_mode === 'url') {
      let host = '';
      try {
        host = new URL(_url).host;
      } catch {
        host = '';
      }
      return t(MODE_TEXT.url, { host });
    }
    return t(MODE_TEXT.sample);
  }

  const layer = {
    id: MESHTASTIC_LAYER_ID,
    name: 'Meshtastic Mesh',
    icon: '📡',
    source: 'Your file · your endpoint · sample',
    // Only an endpoint is polled; a file or the sample never fetches.
    updateInterval: MESH_POLL_MS,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('Meshtastic layer is already initialized');
      _viewer = viewer;
      _panel = panel;
      const draw = drawOf(viewer);
      _rings = draw.shapes({
        id: `${MESHTASTIC_LAYER_ID}:rings`,
        clampTo: 'both',
        show: false,
      });
      _links = draw.lines({
        id: `${MESHTASTIC_LAYER_ID}:links`,
        clampTo: 'both',
        show: false,
      });
      _markers = draw.icons({
        id: `${MESHTASTIC_LAYER_ID}:markers`,
        blend: 'translucent',
        drawOrder: spriteDrawOrder(MESHTASTIC_LAYER_ID),
        show: false,
      });
    },

    enable() {
      _enabled = true;
      for (const set of [_markers, _links, _rings]) if (set) set.show = true;
      installClickHandler();
      if (!_records.size && _mode !== 'url') loadSample();
      else rebuild(records());
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      for (const set of [_markers, _links, _rings]) if (set) set.show = false;
      removeClickHandler();
      clearSelection();
      publishLabels();
      horizon.stop();
      render();
    },

    async update() {
      if (!_enabled || _mode !== 'url' || !_url) return true;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const snapshot = await endpointSource.getSnapshot({
          url: _url,
          signal: request.signal,
        });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        _fetchedAt = snapshot.fetchedAt;
        _stale = false;
        _lastError = null;
        rebuild(snapshot.records);
        return true;
      } catch (error) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:Meshtastic] Endpoint error:', error);
        _lastError = error?.message || msg('Mesh endpoint unavailable');
        _stale = _records.size > 0;
        notifyRow();
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy() {
      layer.disable();
      for (const set of [_markers, _links, _rings]) set?.dispose();
      _markers = _links = _rings = null;
      _records = new Map();
      _pins = [];
      _viewer = null;
      _panel = null;
    },

    /** Shareable display settings only: never the file or the endpoint. */
    getParams() {
      return { rangeKm: _rangeKm, rings: _showRings, ringKm: _ringKm };
    },

    setParams(params = {}) {
      let changed = false;
      if (
        MESH_RANGE_CHOICES_KM.includes(Number(params.rangeKm)) &&
        Number(params.rangeKm) !== _rangeKm
      ) {
        _rangeKm = Number(params.rangeKm);
        drawLinks();
        changed = true;
      }
      if (typeof params.rings === 'boolean' && params.rings !== _showRings) {
        _showRings = params.rings;
        changed = true;
      }
      if (
        MESH_RING_CHOICES_KM.includes(Number(params.ringKm)) &&
        Number(params.ringKm) !== _ringKm
      ) {
        _ringKm = Number(params.ringKm);
        changed = true;
      }
      if (changed) {
        drawRings();
        notifyRow();
        render();
      }
      return true;
    },

    /** Load a file's text (the drop handler calls this). */
    loadText,
    /** Whether a dropped mesh file should come here (the layer is on). */
    acceptsDrops: () => _enabled,
    /** Fly the camera to the loaded nodes. */
    flyToMesh,

    getRowControls() {
      const counts = statusCounts(records());
      const chips = [];
      if (typeof pickFile === 'function')
        chips.push({
          id: 'load-file',
          label: t('Import a file'),
          action: true,
          busy: _busy,
          onClick: () => void chooseFile(),
        });
      if (typeof promptEndpoint === 'function')
        chips.push({
          id: 'endpoint',
          label: t('Endpoint URL…'),
          action: true,
          active: _mode === 'url',
          onClick: () => void chooseEndpoint(),
        });
      chips.push(
        {
          id: 'sample',
          label: t('Sample'),
          active: _mode === 'sample',
          onClick: () => loadSample(),
        },
        {
          id: 'fly',
          label: t('Fly to'),
          action: true,
          disabled: _records.size === 0,
          onClick: () => flyToMesh(),
        },
        {
          id: 'rings',
          label: t('Rings'),
          active: _showRings,
          params: { rings: !_showRings },
        },
        ...MESH_RANGE_CHOICES_KM.map((km) => ({
          id: `range-${km}`,
          group: t('Range'),
          label: t('{n} km', { n: formatNumber(km) }),
          active: _rangeKm === km,
          params: { rangeKm: km },
        })),
      );
      if (_showRings)
        chips.push(
          ...MESH_RING_CHOICES_KM.map((km) => ({
            id: `ring-${km}`,
            group: t('Radius'),
            label: t('{n} km', { n: formatNumber(km) }),
            active: _ringKm === km,
            params: { ringKm: km },
          })),
        );
      return {
        chips,
        legend: MESH_STATUSES.map((status) => ({
          label: t(MESH_STATUS_LABELS[status]),
          count: counts[status],
          color: MESH_STATUS_COLORS[status],
        })),
        info: `${modeText()} · ${t('Links: {count}', { count: formatNumber(_linkCount) })}`,
        infoTitle: t(
          'Community Meshtastic LoRa nodes. Links are estimated from distance and coloured by the weaker SNR. Nodes only: never publish home addresses.',
        ),
      };
    },

    getStats() {
      return {
        count: _records.size,
        lastUpdate: _fetchedAt,
        stale: _stale,
        error: _lastError,
      };
    },

    recordIdForPick(pickId) {
      return pickedRecordId(pickId);
    },

    /** Loaded nodes as plain JSON-safe objects, for tools and QA. */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      return records()
        .slice(0, maxCount)
        .map((r) => ({
          id: r.id,
          shortName: r.shortName,
          hardware: r.hardware,
          cluster: r.cluster,
          status: r.status,
          lat: r.lat,
          lon: r.lon,
          altitudeM: r.altitudeM,
          snr: r.snr,
          lastSeen: r.lastSeen,
        }));
    },
  };
  return layer;
}
