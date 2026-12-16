const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chat } = require('../src/agent');

// No Claude login, local model, network, real screenshots or input automation.
const reply = (text, error) => ({type: 'assistant', error, message: {content: [{type: 'text', text}]}});
const failure = (message, extra = {}) => ({
  type: 'result', subtype: 'error_during_execution', is_error: true, errors: [message], ...extra,
});
const success = result => ({type: 'result', subtype: 'success', is_error: false, result});
const localAnswer = 'Answer from the mock local model.';
const profile = path.join(__dirname, 'fictional-profile');
function turn(steps, {enableFallback, local = async () => localAnswer} = {}) {
  const events = [], permissions = [], requests = [], cloud = [];
  const controller = new AbortController();
  const sdk = {
    tool: name => ({name}),
    createSdkMcpServer: config => config,
    async *query({options}) {
      cloud.push(options);
      for (const step of steps) {
        if (typeof step === 'function') await step(options);
        else if (step instanceof Error) throw step;
        else yield step;
      }
    },
  };
  const args = {
    text: 'Give me a writing prompt.',
    imageJpeg: Buffer.from('synthetic-screen-content'),
    sessionId: 'example-claude-session',
    memoryFile: path.join(profile, 'memory.md'),
    learned: {dir: path.join(profile, 'skills'), list: []},
    alwaysAllow: [], abortController: controller, toolDefs: () => [],
    emit: event => events.push(event),
    askPermission: async tool => { permissions.push(tool); return 'deny'; },
  };
  if (enableFallback !== undefined) args.enableFallback = enableFallback;
  const run = () => chat(args, {sdk, localRun: async request => {
    requests.push(request);
    return local(request);
  }});
  return {args, run, events, permissions, requests, cloud, controller};
}

async function expectLocal(steps, options) {
  const t = turn(steps, options);
  await t.run();
  assert.equal(t.cloud.length, 1);
  assert.equal(t.requests.length, 1);
  const request = t.requests[0];
  assert.equal(request.text, t.args.text);
  assert.equal(path.dirname(request.memoryFile), profile);
  assert.equal(request.imageJpeg,t.args.imageJpeg);
  assert.equal(request.toolDefs,t.args.toolDefs);
  assert.equal(request.askPermission,t.args.askPermission);
  assert.equal(request.abortController.signal, t.controller.signal);
  for (const key of ['sessionId', 'alwaysAllow', 'tools', 'env']) {
    assert.equal(request[key], undefined, 'Local chat must not inherit ' + key);
  }
  assert.deepEqual(t.permissions, []);
  const output = t.events.filter(e => ['note','text','error'].includes(e.type));
  assert.deepEqual(output.map(e => e.type), ['note', 'text']);
  assert.match(output[0].text, /qwen/i);
  assert.equal(output[1].text, localAnswer);
}

async function expectNoReplay(steps, options) {
  const t = turn(steps, options);
  let error;
  try { await t.run(); } catch (err) { error = err; }
  if (error) assert.doesNotMatch(String(error), /TypeError|ReferenceError|AssertionError/);
  assert.equal(t.cloud.length, 1);
  assert.equal(t.requests.length, 0);
  assert.ok(!t.events.some(e => e.type === 'note' && /qwen/i.test(e.text)));
  return t;
}

test('structured Claude auth failure and its terminal event switch to Qwen exactly once', async () => {
  await expectLocal([
    {type: 'system', subtype: 'init', session_id: 'example-claude-session'},
    reply('Please sign in again.', 'authentication_failed'),
    failure('Authentication failed'),
  ]);
});

test('legacy Claude sign-in text is handled without speaking the error first', async () => {
  const message = 'Failed to authenticate: this login reached its time limit and cannot be renewed';
  await expectLocal([reply(message), {type: 'result', subtype: 'success', is_error: true, result: message}]);
});

test('rate limit in the SDK errors array can trigger a single text-only turn', async () => {
  await expectLocal([failure('API Error: 429 Too Many Requests')], {enableFallback: true});
});

test('overload code and network outage before Claude replies can switch providers', async () => {
  await expectLocal([reply('Unavailable', 'overloaded'), failure('Unavailable')]);
  await expectLocal([Object.assign(new Error('getaddrinfo ENOTFOUND api.anthropic.com'), {code: 'ENOTFOUND'})]);
});

test('a warning and an ordinary answer mentioning rate limits stay on Claude', async () => {
  const text = 'A 429 rate limit means too many requests.';
  const t = await expectNoReplay([
    {type: 'rate_limit_event', rate_limit_info: {status: 'allowed_warning'}},
    reply(text), success(text),
  ]);
  assert.deepEqual(t.events.filter(e => e.type === 'text').map(e => e.text), [text]);
});

test('a user can disable local fallback', async () => {
  await expectNoReplay([failure('API Error: 429 Too Many Requests')], {enableFallback: false});
});

test('a partial answer prevents failover even if a later request hits quota', async () => {
  const t = await expectNoReplay([reply('A partial answer.'), failure('API Error: 429 Too Many Requests')]);
  assert.ok(t.events.some(e => e.type === 'text' && e.text === 'A partial answer.'));
});

test('a denied permission prevents replay even before a tool event arrives', async () => {
  const t = await expectNoReplay([
    options => options.canUseTool('Bash', {command: 'echo test'}),
    failure('API Error: 429 Too Many Requests'),
  ]);
  assert.deepEqual(t.permissions, ['Bash']);
});

test('Claude tool activity prevents replay, including automatically approved tools', async () => {
  await expectNoReplay([
    {type: 'assistant', message: {content: [{type: 'tool_use', name: 'Write', input: {file_path: 'example.md'}}]}},
    failure('API Error: 429 Too Many Requests'),
  ]);
  await expectNoReplay([
    options => options.canUseTool('Read', {file_path: 'example.md'}),
    failure('API Error: 429 Too Many Requests'),
  ]);
});

test('a user cancellation blocks both initial and late local replies', async () => {
  await expectNoReplay([({abortController}) => abortController.abort(), failure('API Error: 429 Too Many Requests')]);
  const t = turn([failure('API Error: 429 Too Many Requests')], {
    local: async () => { t.controller.abort(); return localAnswer; },
  });
  await t.run().catch(() => {});
  assert.equal(t.requests.length, 1);
  assert.ok(t.controller.signal.aborted);
  assert.ok(!t.events.some(e => e.type === 'text'));
});

test('model refusals and organization policy errors never reroute', async () => {
  await expectNoReplay([
    {type: 'system', subtype: 'model_refusal_no_fallback', content: 'Refused'},
    failure('API Error: 429 Too Many Requests'),
  ]);
  await expectNoReplay([
    reply('Failed to authenticate: organization not permitted', 'oauth_org_not_allowed'),
    failure('Failed to authenticate: organization not permitted'),
  ]);
  await expectNoReplay([failure('Access denied', {startup_failure_reason: 'provider_not_allowed'})]);
});

test('an unavailable local model yields actionable information without retrying', async () => {
  const t = turn([failure('API Error: 429 Too Many Requests')], {
    local: async () => { throw new Error('Qwen is missing. Install the local model.'); },
  });
  await assert.rejects(t.run(), /qwen|local model|ollama/i);
  assert.equal(t.cloud.length, 1);
  assert.equal(t.requests.length, 1);
  assert.ok(!t.events.some(e => e.type === 'text'));
});

test('direct Local mode skips Claude, passes no login or stored approvals, and remembers short local context only',async()=>{
  let seen;
  const t=turn([failure('should not be called')],{local:async args=>{seen=args;return 'hello';}});
  t.args.preferLocal=true;
  t.args.alwaysAllow=['Write'];
  t.args.localHistory=[];
  await t.run();
  assert.equal(t.cloud.length,0);
  assert.equal(seen.alwaysAllow,undefined);
  assert.equal(seen.sessionId,undefined);
  assert.deepEqual(t.args.localHistory,[{user:t.args.text,answer:'hello'}]);
  assert.match(t.events[0].text,/using local/i);
  assert.doesNotMatch(t.events[0].text,/unavailable|no screen/i);
});
test('legacy policy diagnostics cannot be replaced by a service exception',async()=>{
  await expectNoReplay([reply('API Error: 401 organization access denied'),failure('API Error: 429')]);
});
test('five-hour quota routes to the local tool agent even without a structured SDK code',async()=>{
  await expectLocal([failure("You've hit your 5-hour limit")]);
});
