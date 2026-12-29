import { readResponseTextCapped } from '../../sources/httpBody.js';
import { MAX_WORLD_MESH_NODES, parseMeshText } from './records.js';

/** The largest endpoint response read, bytes. */
export const MESH_ENDPOINT_MAX_BYTES = 8 * 1024 * 1024;
/** The largest worldwide-feed response read, bytes (about 3.5 MB late 2026). */
export const MESH_WORLD_MAX_BYTES = 24 * 1024 * 1024;

/**
 * The "World live" preset: meshmap.net's public `nodes.json`, relayed by
 * the local dev/preview server (server/standalone/meshfeed-proxy.js)
 * because meshmap.net sends no CORS header. Also accepted as an endpoint.
 */
export const MESH_WORLD_FEED_URL = '/meshfeed/meshmap';
/** Where the world feed's data comes from, for the on-screen credit. */
export const MESH_WORLD_FEED_SOURCE = 'https://meshmap.net';

/**
 * Whether `value` is an http(s) URL the browser may fetch, or a path on
 * this server (such as the world-feed preset `/meshfeed/meshmap`). An
 * http(s) endpoint the person enters is fetched straight from the page (it
 * must allow cross-origin reads); a path goes to this app's own server.
 * @param {unknown} value
 * @returns {string|null} The normalized URL or path, or null.
 */
export function normalizeEndpointUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    try {
      const url = new URL(trimmed, 'http://same-origin.invalid');
      return `${url.pathname}${url.search}`;
    } catch {
      return null;
    }
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // No credentials in the URL: they would sit in memory and in errors.
  if (url.username || url.password) return null;
  return url.href;
}

/**
 * A source that reads a Meshtastic MQTT-to-JSON or meshmap-style JSON
 * endpoint the person entered.
 */
export function createMeshtasticEndpointSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
} = {}) {
  return {
    async getSnapshot({ url, signal } = {}) {
      const world = normalizeEndpointUrl(url) === MESH_WORLD_FEED_URL;
      signal?.throwIfAborted();
      const target = normalizeEndpointUrl(url);
      if (!target) throw new Error('No valid endpoint URL');
      const response = await fetchImpl(target, {
        signal,
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok)
        throw new Error(`Mesh endpoint unavailable (HTTP ${response.status})`);
      const body = await readResponseTextCapped(
        response,
        world ? MESH_WORLD_MAX_BYTES : MESH_ENDPOINT_MAX_BYTES,
        signal,
      );
      signal?.throwIfAborted();
      return {
        records: parseMeshText(body, {
          now: now(),
          ...(world ? { maxNodes: MAX_WORLD_MESH_NODES } : {}),
        }),
        fetchedAt: now(),
      };
    },
  };
}
