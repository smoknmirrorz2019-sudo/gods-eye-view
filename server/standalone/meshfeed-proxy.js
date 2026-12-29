/**
 * Local relay for the Meshtastic Mesh layer's "World live" feed.
 *
 * meshmap.net publishes every node it hears on the public Meshtastic MQTT
 * broker as one `nodes.json`, but sends no CORS header, so a page on
 * localhost cannot read it directly. The dev and preview servers relay it at
 * `MESHFEED_PATH` instead: no key, no cookies sent upstream, one upstream
 * read per minute at most however many tabs ask (the source itself is
 * rebuilt about once a minute), and the last good copy is served when the
 * source is briefly down.
 *
 * A static deploy (no Vite server) has no relay: host a small proxy of your
 * own at the same path to use the feed there.
 */

/** The local path the layer reads the world feed from. */
export const MESHFEED_PATH = '/meshfeed/meshmap';
/** The upstream feed. */
export const MESHFEED_UPSTREAM = 'https://meshmap.net/nodes.json';

const TTL_MS = 60_000;
const STALE_MAX_MS = 30 * 60_000;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 24 * 1024 * 1024;

async function readCapped(response) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error('meshfeed_too_large');
    return Buffer.from(text);
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('meshfeed_too_large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * The relay's request handler, `(req, res, next)`.
 * @param {{fetchImpl?: typeof fetch, now?: () => number, warn?: Function}} [options]
 */
export function createMeshfeedHandler({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  warn = (...args) => console.warn(...args),
} = {}) {
  /** @type {{body: Buffer, at: number, lastModified: string|null}|null} */
  let cached = null;
  let inFlight = null;

  async function load() {
    const response = await fetchImpl(MESHFEED_UPSTREAM, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'follow',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'gods-eye-view meshtastic-layer (local relay; see docs/meshtastic-layer.md)',
      },
    });
    if (!response.ok) throw new Error(`meshfeed_http_${response.status}`);
    const body = await readCapped(response);
    cached = {
      body,
      at: now(),
      lastModified: response.headers?.get?.('last-modified') ?? null,
    };
    return cached;
  }

  async function current() {
    if (cached && now() - cached.at < TTL_MS) return cached;
    inFlight ??= load().finally(() => {
      inFlight = null;
    });
    try {
      return await inFlight;
    } catch (error) {
      if (cached && now() - cached.at < STALE_MAX_MS) {
        warn(
          '[meshfeed] upstream failed, serving the last copy:',
          error?.message,
        );
        return cached;
      }
      throw error;
    }
  }

  return async function meshfeed(req, res, next) {
    const path = String(req.url || '').split('?', 1)[0];
    if (path !== MESHFEED_PATH) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET, HEAD');
      res.end();
      return;
    }
    try {
      const copy = await current();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Meshfeed-Source', MESHFEED_UPSTREAM);
      res.setHeader('X-Meshfeed-Fetched', new Date(copy.at).toISOString());
      if (copy.lastModified)
        res.setHeader('X-Meshfeed-Last-Modified', copy.lastModified);
      res.setHeader('Content-Length', String(copy.body.byteLength));
      res.end(req.method === 'HEAD' ? undefined : copy.body);
    } catch (error) {
      warn('[meshfeed] upstream unavailable:', error?.message);
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: 'meshfeed_unavailable' }));
    }
  };
}

/** Vite plugin: the relay on the dev and preview servers. */
export function meshfeedProxyPlugin(options) {
  const install = (server) => {
    server.middlewares.use(createMeshfeedHandler(options));
  };
  return {
    name: 'meshtastic-meshfeed-proxy',
    configureServer: install,
    configurePreviewServer: install,
  };
}
