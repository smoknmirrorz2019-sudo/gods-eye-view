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
  MESH_DETAIL_LIMIT,
  MESH_LINK_COLORS,
  MESH_RANGE_CHOICES_KM,
  MESH_REGIONS,
  MESH_RING_CHOICES_KM,
  MESH_STATUS_COLORS,
  MESH_STATUS_LABELS,
  densestRect,
  describeMeshNode,
  hexToRgba,
  inRect,
  meshBounds,
  meshLinks,
  meshMarkerImage,
  statusCounts,
} from './model.js';
import { MESHTASTIC_SAMPLE } from './sampleNodes.js';
import {
  MESH_WORLD_FEED_URL,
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
/** The worldwide feed is read at most this often (the source rebuilds about once a minute). */
export const MESH_WORLD_POLL_MS = 5 * 60_000;
const MARKER_PX = 22;
const POINT_PX = 7;
/**
 * How far around a click a dense point is looked for, CSS px (as the
 * satellites layer's dots): a 4-8 px point is mostly missed by the exact
 * 3x3 pick.
 */
const POINT_PICK_WINDOW_PX = 14;
/** Dense points shrink with distance so a continent of nodes stays legible. */
const POINT_SCALE_BY_DISTANCE = Object.freeze({
  near: 50_000,
  nearValue: 1.2,
  far: 15_000_000,
  farValue: 0.55,
});
const POINT_OUTLINE = Object.freeze([1, 1, 1, 0.85]);
const LABEL_COHORT_LIMIT = 200;

const MODE_TEXT = Object.freeze({
  sample: msg('Sample mesh (fictional)'),
  file: msg('File: {name}'),
  url: msg('Endpoint: {host}'),
  world: msg('World live · meshmap.net'),
});

/** Statuses shown in the legend for each kind of source. */
const LEGEND_STATUSES = Object.freeze({
  world: Object.freeze(['online', 'recent', 'offline']),
  other: Object.freeze(['online', 'deployed', 'offline', 'planned']),
});

/** "just now", "5m ago", "3h ago". */
function shortAgo(ms, from) {
  const minutes = Math.max(0, Math.floor((from - ms) / 60_000));
  if (minutes < 1) return t('just now');
  if (minutes < 60) return t('{minutes}m ago', { minutes });
  return t('{count}h ago', { count: Math.floor(minutes / 60) });
}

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
  /** Plain points for a dense mesh (above MESH_DETAIL_LIMIT nodes). */
  let _points = null;
  /** Whether the loaded mesh is drawn as dense points. */
  let _dense = false;
  /** The nodes that get links, rings and labels: all, or those in view. */
  let _detail = [];
  /** Nodes in view when they were too many for detail, else null. */
  let _crowdedInView = null;
  let _moveEnd = null;
  let _lastWorldAttempt = 0;
  let _records = new Map();
  let _pins = [];
  let _linkCount = 0;
  let _mode = 'sample';
  let _fileName = null;
  let _url = normalizeEndpointUrl(initialEndpoint);
  if (_url) _mode = _url === MESH_WORLD_FEED_URL ? 'world' : 'url';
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
    items: () => (_dense ? [] : _pins),
    onChange: (changed) => {
      if (_dense) return;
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
    const links = meshLinks(_detail, _rangeKm * 1000);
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
      _detail.map((record) => {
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
    const detailIds = new Set(_detail.map((r) => r.id));
    const labelled = _dense
      ? _pins.filter((pin) => detailIds.has(pin.record.id))
      : _pins;
    const entries = _enabled
      ? labelled.slice(0, LABEL_COHORT_LIMIT).map((pin) =>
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

  function pointItem(record) {
    return {
      id: `${PICK_PREFIX}${record.id}`,
      pos: { lon: record.lon, lat: record.lat, height: 0 },
      height: 'absolute',
      pixelSize: POINT_PX,
      color: hexToRgba(
        MESH_STATUS_COLORS[record.status] || MESH_STATUS_COLORS.planned,
        record.status === 'offline' ? 0.75 : 1,
      ),
      outlineColor: POINT_OUTLINE,
      outlineWidth: 1,
      scaleByDistance: POINT_SCALE_BY_DISTANCE,
      // Over the ground and tiles; the set's horizon cull hides the far side.
      disableDepthTest: Number.POSITIVE_INFINITY,
    };
  }

  /**
   * Which nodes get links, rings and labels: every node of a small mesh;
   * for a dense one, the nodes in view once they are at most
   * MESH_DETAIL_LIMIT, else none.
   */
  function chooseDetail() {
    const all = records();
    if (!_dense) {
      _detail = all;
      _crowdedInView = null;
      return;
    }
    const camera = _viewer ? findCamera(_viewer) : null;
    const rect = camera?.viewRectangle?.() ?? null;
    const inView = rect ? all.filter((r) => inRect(r, rect)) : all;
    if (inView.length <= MESH_DETAIL_LIMIT) {
      _detail = inView;
      _crowdedInView = null;
    } else {
      _detail = [];
      _crowdedInView = inView.length;
    }
  }

  function drawDetail() {
    chooseDetail();
    drawLinks();
    drawRings();
    publishLabels();
    notifyRow();
    render();
  }

  function rebuild(list) {
    _records = new Map(list.map((record) => [record.id, record]));
    _dense = list.length > MESH_DETAIL_LIMIT;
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
    if (_dense) {
      _markers?.set([]);
      _points?.set(list.map(pointItem));
    } else {
      _points?.set([]);
      _markers?.set(_pins.map((pin) => pin.item));
      if (_enabled) horizon.update();
    }
    chooseDetail();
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
      let pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      let id = pickedRecordId(pickId);
      // A dense mesh draws its nodes as points a few pixels wide: on open
      // map, the node within a small window of the click is the one meant.
      if (!id && !picked && typeof click.windowHit === 'function') {
        const near = click.windowHit(
          POINT_PICK_WINDOW_PX,
          POINT_PICK_WINDOW_PX,
        );
        const nearId = pickedRecordId(near?.id);
        if (nearId) {
          pickId = near.id;
          id = nearId;
        }
      }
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

  function installMoveEnd() {
    if (_moveEnd || !_viewer) return;
    // A dense mesh works out links, rings and labels for the nodes in view
    // once the camera settles (never per frame).
    _moveEnd =
      findCamera(_viewer)?.on?.('moveEnd', () => {
        if (_enabled && _dense) drawDetail();
      }) ?? null;
  }

  // ---- data --------------------------------------------------------------
  function loadSample({ forget = false } = {}) {
    _request?.abort();
    if (forget && _mode === 'world') {
      _url = null;
      storeEndpoint?.(null);
    }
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
    _mode = url === MESH_WORLD_FEED_URL ? 'world' : 'url';
    _lastWorldAttempt = 0;
    _flyOnLoad = _mode !== 'world';
    await layer.update();
  }

  /** Switch to the worldwide live feed (meshmap.net through the local relay). */
  async function chooseWorld() {
    if (_mode === 'world' && _records.size) return;
    _request?.abort();
    _url = MESH_WORLD_FEED_URL;
    storeEndpoint?.(MESH_WORLD_FEED_URL);
    _mode = 'world';
    _lastError = null;
    _lastWorldAttempt = 0;
    // Keep the current view: the nodes appear wherever the camera is.
    _flyOnLoad = false;
    notifyRow();
    await layer.update();
  }

  /** Fly to a quick region of the worldwide feed. */
  function flyToRegion(key) {
    const region = MESH_REGIONS[key];
    const camera = _viewer ? findCamera(_viewer) : null;
    if (!region || !camera) return false;
    announceNavigationAuthority('meshtastic-fly-to-region');
    camera.flyTo({ rect: { ...region.rect } }, { durationS: 2 });
    return true;
  }

  function flyToMesh() {
    const camera = _viewer ? findCamera(_viewer) : null;
    // A dense mesh: its busiest part, not the whole planet.
    const rect = _dense ? densestRect(records()) : meshBounds(records());
    if (!camera || !rect) return false;
    announceNavigationAuthority('meshtastic-fly-to-mesh');
    camera.flyTo({ rect }, { durationS: 2 });
    return true;
  }

  function modeText() {
    if (_mode === 'world') return t(MODE_TEXT.world);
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
    source: 'Your file · your endpoint · meshmap.net (World live) · sample',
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
      _points = draw.points({
        id: `${MESHTASTIC_LAYER_ID}:points`,
        // Drawn over everything: hidden past the horizon instead.
        horizonCull: true,
        show: false,
      });
    },

    enable() {
      _enabled = true;
      for (const set of [_markers, _points, _links, _rings])
        if (set) set.show = true;
      installClickHandler();
      installMoveEnd();
      if (!_records.size && _mode !== 'url' && _mode !== 'world') loadSample();
      else rebuild(records());
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      for (const set of [_markers, _points, _links, _rings])
        if (set) set.show = false;
      removeClickHandler();
      _moveEnd?.();
      _moveEnd = null;
      clearSelection();
      publishLabels();
      horizon.stop();
      render();
    },

    async update() {
      if (!_enabled || (_mode !== 'url' && _mode !== 'world') || !_url)
        return true;
      if (_mode === 'world') {
        // Polite polling: at most every five minutes, failures included.
        if (_lastWorldAttempt && now() - _lastWorldAttempt < MESH_WORLD_POLL_MS)
          return true;
        _lastWorldAttempt = now();
        notifyRow();
      }
      _request?.abort();
      const request = new AbortController();
      _request = request;
      if (_mode === 'world') notifyRow();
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
        _lastError =
          _mode === 'world'
            ? _records.size
              ? msg('World feed unavailable; showing the last nodes')
              : msg('World feed unavailable; is npm run dev running?')
            : error?.message || msg('Mesh endpoint unavailable');
        _stale = _records.size > 0;
        notifyRow();
        return false;
      } finally {
        if (_request === request) {
          _request = null;
          notifyRow();
        }
      }
    },

    destroy() {
      layer.disable();
      for (const set of [_markers, _points, _links, _rings]) set?.dispose();
      _markers = _points = _links = _rings = null;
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
    /** Fly the camera to the loaded nodes (a dense mesh: its busiest part). */
    flyToMesh,
    /** Fly to a quick region (`north-america`, `europe`, `asia-pacific`, `world`). */
    flyToRegion,
    /** Switch to the worldwide live feed. */
    chooseWorld,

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
          group: t('Feed'),
          label: t('Sample'),
          active: _mode === 'sample',
          onClick: () => loadSample({ forget: true }),
        },
        {
          id: 'world',
          group: t('Feed'),
          label: t('World live'),
          active: _mode === 'world',
          busy: _mode === 'world' && Boolean(_request),
          onClick: () => void chooseWorld(),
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
      if (_mode === 'world')
        chips.push(
          ...Object.entries(MESH_REGIONS).map(([key, region]) => ({
            id: `region-${key}`,
            group: t('Region'),
            label: t(region.label),
            action: true,
            onClick: () => flyToRegion(key),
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
      const legendStatuses =
        _mode === 'world' ? LEGEND_STATUSES.world : LEGEND_STATUSES.other;
      const info = [modeText()];
      if (_mode === 'world') {
        info.push(t('Nodes: {count}', { count: formatNumber(_records.size) }));
        if (Number.isFinite(_fetchedAt))
          info.push(t('Updated {age}', { age: shortAgo(_fetchedAt, now()) }));
      }
      info.push(
        _crowdedInView === null
          ? t('Links: {count}', { count: formatNumber(_linkCount) })
          : t('Zoom in for links ({count} nodes in view)', {
              count: formatNumber(_crowdedInView),
            }),
      );
      return {
        chips,
        legend: legendStatuses
          .filter((status) => MESH_STATUSES.includes(status))
          .map((status) => ({
            label: t(MESH_STATUS_LABELS[status]),
            count: counts[status],
            color: MESH_STATUS_COLORS[status],
          })),
        info: info.join(' · '),
        infoTitle:
          _mode === 'world'
            ? t(
                'Node data: meshmap.net, from public Meshtastic MQTT. Online: heard in the last hour; heard today: in the last 24 hours. Positions are shown no finer than each node shares them.',
              )
            : t(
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
          role: r.role ?? null,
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
