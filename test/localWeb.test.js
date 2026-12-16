const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { setImmediate: tick } = require('node:timers/promises');
const dns = require('node:dns/promises');
const https = require('node:https');
const z = require('zod');
const { build } = require('../src/localWeb');

const address = '93.184.216.34';
const page = { url: 'https://example.org/post?a=1#section', prompt: 'Summarize.' };
const text = result => result.content[0].text;
function fake(t, { host = [address], body = '<p>Hi</p>', status = 200, headers = {}, signal, lookup } = {}) {
  const lookups = [], requests = [];
  t.mock.method(dns, 'lookup', async (name, options) => {
    lookups.push([name, options]);
    return lookup ? lookup() : host.map(address => ({ address }));
  });
  t.mock.method(https, 'get', (options, callback) => {
    requests.push(options);
    const req = new EventEmitter();
    const res = Readable.from((Array.isArray(body) ? body : [body]).map(b => Buffer.from(b)));
    res.statusCode = status;
    res.headers = { 'content-type': 'text/html; charset=utf-8', ...headers };
    queueMicrotask(() => callback(res));
    return req;
  });
  const defs = build({ signal })(z);
  assert.deepEqual(defs.map(d => [d.name, d.kind]), [['WebFetch', 'web'], ['WebSearch', 'web']]);
  return { lookups, requests, read: defs[0].handler, search: defs[1].handler };
}

test('HTTPS pins DNS, retains TLS host, sends no cookies, local prompt or fragment, and reads inert text', async t => {
  const { read, lookups, requests } = fake(t, { body: [
    '<title>Test</title><script>secret()</script><div>Cats &amp; dogs &#x1F415;</div>',
    '<style>p{}</style><p>Next <b>story</b></p><img src="https://other.org/track">',
  ] });
  assert.equal(requests.length, 0);
  const result = await read(page);
  assert.equal(result.isError, undefined);
  assert.match(text(result), /Test Cats & dogs 🐕 Next story/);
  assert.doesNotMatch(text(result), /secret|other.org|section|p\{\}/);
  assert.deepEqual(lookups, [['example.org', { all: true }]]);
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.equal(req.hostname, address);
  assert.equal(req.headers.Host, 'example.org');
  assert.equal(req.servername, 'example.org');
  assert.equal(req.path, '/post?a=1');
  assert.equal(req.agent, false);
  assert.equal(req.rejectUnauthorized, true);
  assert.ok(req.signal instanceof AbortSignal);
  assert.doesNotMatch(JSON.stringify(req), /cookie|authorization|Summarize|section/i);
});

test('reject non-public hosts, credential URLs, custom ports and alternate representations before DNS', async t => {
  const { read, lookups, requests } = fake(t);
  for (const url of ['file:///etc', 'http://example.org', 'https://a:b@example.org/', 'https://@example.org',
    'https://127.0.0.1', 'https://[::1]', 'https://0x7f000001', 'https://2130706433', 'https://localhost.',
    'https://thing.local', 'https://api.internal', 'https://example.org:8443', 'https://example.org?access_token=private',
    'https://example.org?X-Amz-Signature=private', 'https://user\\@example.org', 'https://example.org/\r\nX-Test:true']) {
    const response = await read({ url });
    assert.equal(response.isError, true, url);
    assert.doesNotMatch(text(response), /private/);
  }
  assert.equal(lookups.length + requests.length, 0);
});

test('reject sensitive search terms and encoded credentials before DNS', async t => {
  const { read, search, lookups } = fake(t);
  assert.equal((await read({ url: 'https://example.org/?q=token%3Dprivate' })).isError, true);
  assert.equal((await search({ query: 'please check bearer 000000000' })).isError, true);
  assert.equal((await search({ query: 'hidden\u202equery' })).isError, true);
  assert.equal(lookups.length, 0);
});

test('reject reserved and mixed DNS results without opening sockets', async t => {
  const host = [address];
  const { read, requests } = fake(t, { host });
  for (const ip of ['0.0.0.0', '10.0.0.1', '100.64.1.1', '127.2.3.4', '169.254.169.254', '168.63.129.16',
    '172.31.9.9', '192.168.1.1', '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '2002:7f00:1::', '64:ff9b::a00:1', '2001:db8::1']) {
    host[1] = ip;
    assert.match(text(await read(page)), /public Internet/, ip);
  }
  assert.equal(requests.length, 0);
});

test('accept public IPv6 and bound visible text', async t => {
  const { read, requests } = fake(t, { host: ['2606:4700:4700::1111'], body: 'a'.repeat(9000), headers: { 'content-type': 'text/plain' } });
  const result = await read(page);
  assert.equal(requests[0].hostname, '2606:4700:4700::1111');
  assert.match(text(result), /truncated/);
  assert.ok(text(result).length < 6200);
});

for (const [name, response, pattern] of [
  ['redirect', { status: 302, headers: { location: 'https://127.0.0.1' } }, /redirected/],
  ['rate limit', { status: 429 }, /HTTP 429/],
  ['compressed response', { headers: { 'content-encoding': 'gzip' } }, /supported text/],
  ['binary response', { headers: { 'content-type': 'image/jpeg' } }, /supported text/],
  ['large declared size', { headers: { 'content-length': '2000000' } }, /download limit/],
  ['large chunk stream', { body: [Buffer.alloc(900000), Buffer.alloc(200000)] }, /download limit/],
]) {
  test('WebFetch blocks ' + name + ' without following anything', async t => {
    const { read, requests } = fake(t, response);
    const result = await read(page);
    assert.equal(result.isError, true);
    assert.match(text(result), pattern);
    assert.equal(requests.length, 1);
  });
}

test('WebSearch parses HTML and Lite results without following them and omits unsafe ones', async t => {
  const { search, requests } = fake(t, { body: [
    '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=test"><b>Title</b> &amp; more</a>',
    '<a class="result__snippet">A <b>useful</b> summary</a>',
    '<a href="https://example.org/b" class="result-link">Second</a><td class="result-snippet">Another.</td>',
    '<a href="https://127.0.0.1" class="result-link">Bad</a>',
    '<td class="result-snippet">Bad snippet</td><a class="result-link">Missing URL</a>',
  ] });
  const result = await search({ query: 'a & b' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].servername, 'html.duckduckgo.com');
  assert.equal(requests[0].path, '/html/?q=a+%26+b');
  assert.match(text(result), /Title & more\nhttps:\/\/example\.org\/a\nA useful summary/);
  assert.match(text(result), /Second\nhttps:\/\/example\.org\/b\nAnother\./);
  assert.doesNotMatch(text(result), /Bad|Missing URL|127\.0|rut=/);
});

test('WebSearch never fabricates results if the provider serves a challenge', async t => {
  const { search, requests } = fake(t, { body: '<form>Complete this challenge</form>' });
  assert.equal((await search({ query: ' ' })).isError, true);
  assert.equal((await search({ query: 'Raiku' })).isError, true);
  assert.equal(requests.length, 1);
});

test('aborted call cannot start DNS', async t => {
  const { read, lookups } = fake(t, { signal: AbortSignal.abort() });
  assert.match(text(await read(page)), /cancelled/);
  assert.equal(lookups.length, 0);
});

test('deadline interrupts stalled lookup and late DNS answer cannot start a request', async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => { assert.equal(ms, 12000); return deadline.signal; });
  const pending = Promise.withResolvers();
  const { read, requests } = fake(t, { lookup: () => pending.promise });
  const action = read(page);
  deadline.abort();
  assert.match(text(await action), /timed out/);
  pending.resolve([{ address }]);
  await tick();
  assert.equal(requests.length, 0);
});
