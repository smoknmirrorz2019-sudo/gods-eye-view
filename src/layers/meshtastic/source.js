import { readResponseTextCapped } from '../../sources/httpBody.js';
import { parseMeshText } from './records.js';

/** The largest endpoint response read, bytes. */
export const MESH_ENDPOINT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Whether `value` is an http(s) URL the browser may fetch. No endpoint is
 * built in: the person enters one, and it is fetched straight from the page
 * (the endpoint must allow cross-origin reads), never through the proxy.
 * @param {unknown} value
 * @returns {string|null} The normalized URL, or null.
 */
export function normalizeEndpointUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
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
        MESH_ENDPOINT_MAX_BYTES,
        signal,
      );
      signal?.throwIfAborted();
      return { records: parseMeshText(body, { now: now() }), fetchedAt: now() };
    },
  };
}
