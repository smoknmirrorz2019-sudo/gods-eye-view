import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MESHFEED_PATH,
  MESHFEED_UPSTREAM,
  createMeshfeedHandler,
} from './meshfeed-proxy.js';

function call(handler, url, method = 'GET') {
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
      end(body) {
        resolve({ ...this, body: body ? String(body) : '' });
      },
    };
    handler({ url, method }, res, () => resolve({ next: true }));
  });
}

test('relays meshmap.net once a minute, keeps the last copy through an outage', async () => {
  let clock = 0;
  let calls = 0;
  let fail = false;
  const handler = createMeshfeedHandler({
    now: () => clock,
    warn() {},
    fetchImpl: async (url, init) => {
      calls++;
      assert.equal(url, MESHFEED_UPSTREAM);
      assert.equal(init.credentials, 'omit');
      if (fail) return new Response('down', { status: 503 });
      return new Response(`{"n":${calls}}`, { status: 200 });
    },
  });
  assert.deepEqual(await call(handler, '/other'), { next: true });
  const first = await call(handler, `${MESHFEED_PATH}?t=1`);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body, '{"n":1}');
  assert.equal(first.headers['cache-control'], 'no-store');
  clock = 30_000;
  assert.equal((await call(handler, MESHFEED_PATH)).body, '{"n":1}');
  assert.equal(calls, 1);
  clock = 61_000;
  fail = true;
  const stale = await call(handler, MESHFEED_PATH);
  assert.equal(stale.statusCode, 200);
  assert.equal(stale.body, '{"n":1}');
  assert.equal(calls, 2);
  clock = 61_000 + 31 * 60_000;
  assert.equal((await call(handler, MESHFEED_PATH)).statusCode, 502);
  assert.equal((await call(handler, MESHFEED_PATH, 'POST')).statusCode, 405);
});
