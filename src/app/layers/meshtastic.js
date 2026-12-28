import { createMeshtasticLayer } from '../../layers/meshtastic/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { t } from '../../i18n/index.js';

/** Where the entered endpoint is remembered, on this device only. */
const ENDPOINT_STORAGE_KEY = 'gev.meshtastic.endpoint';
/** Files the mesh layer claims when dropped while it is on. */
export const MESH_DROP_FILE_PATTERN = /\.(mesh|meshtastic)\.(geo)?json$/i;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const storage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

function readFileText(file) {
  if (!file) return Promise.resolve(null);
  if (file.size > MAX_FILE_BYTES)
    return Promise.reject(new Error('File is over 8 MB'));
  return file.text().then((text) => ({ name: file.name, text }));
}

/** A one-off file picker for JSON / GeoJSON. */
function pickFile() {
  const doc = globalThis.document;
  if (!doc) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const inputEl = doc.createElement('input');
    inputEl.type = 'file';
    inputEl.accept = '.json,.geojson,application/json,application/geo+json';
    inputEl.style.display = 'none';
    inputEl.addEventListener(
      'change',
      () => {
        const file = inputEl.files?.[0] ?? null;
        inputEl.remove();
        readFileText(file).then(resolve, reject);
      },
      { once: true },
    );
    inputEl.addEventListener('cancel', () => {
      inputEl.remove();
      resolve(null);
    });
    doc.body?.appendChild(inputEl);
    inputEl.click();
  });
}

function promptEndpoint(current) {
  const answer = globalThis.prompt?.(
    t('Meshtastic JSON endpoint URL, polled every 60 s. Leave empty to stop.'),
    current || '',
  );
  return Promise.resolve(answer === undefined ? null : answer);
}

function storeEndpoint(url) {
  const store = storage();
  try {
    if (url) store?.setItem(ENDPOINT_STORAGE_KEY, url);
    else store?.removeItem(ENDPOINT_STORAGE_KEY);
  } catch {
    // Private mode or a full store: the endpoint lasts for this page only.
  }
}

/**
 * A dropped `*.mesh.json` / `*.meshtastic.json` / `*.mesh.geojson` goes to
 * the mesh layer while it is on; anything else (and any drop while it is
 * off) is left to the general Import.
 */
function installDrop(layer) {
  const doc = globalThis.document;
  if (!doc?.addEventListener) return;
  doc.addEventListener(
    'drop',
    (event) => {
      if (!layer.acceptsDrops()) return;
      const files = [...(event.dataTransfer?.files || [])];
      if (
        !files.length ||
        !files.every((f) => MESH_DROP_FILE_PATTERN.test(f.name))
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      doc.body?.classList?.remove('gev-geo-import-drag');
      void readFileText(files[0])
        .then((file) => file && layer.loadText(file.text, file.name))
        .catch((error) =>
          console.warn('[Data:Meshtastic] Dropped file refused:', error),
        );
    },
    { capture: true },
  );
}

/** Wire the Meshtastic Mesh layer into the application catalog. */
export function createApplicationMeshtastic(options = {}) {
  let initialEndpoint = null;
  try {
    initialEndpoint = storage()?.getItem(ENDPOINT_STORAGE_KEY) ?? null;
  } catch {
    initialEndpoint = null;
  }
  const layer = createMeshtasticLayer({
    overlayHost,
    picking,
    pointer: { isPointerFree },
    pickFile,
    promptEndpoint,
    storeEndpoint,
    initialEndpoint,
    ...options,
  });
  installDrop(layer);
  return layer;
}
