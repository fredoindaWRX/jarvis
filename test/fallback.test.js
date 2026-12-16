const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chat, glance, learn } = require('../src/agent');

// No Claude login, local model, network, real screenshots or input automation.
const reply = (text, error) => ({type: 'assistant', error, message: {content: [{type: 'text', text}]}});
const failure = (message, extra = {}) => ({
  type: 'result', subtype: 'error_during_execution', is_error: true, errors: [message], ...extra,
});
const success = result => ({type: 'result', subtype: 'success', is_error: false, result});
const localAnswer = 'Answer from the mock local model.';
const profile = path.join(__dirname, 'fictional-profile');
function turn(steps, {enableFallback, ready=false, local = async () => localAnswer, closed=()=>{}} = {}) {
  const events = [], permissions = [], requests = [], cloud = [];
  const controller = new AbortController();
  const sdk = {
    tool: (name,_description,_shape,handler) => ({name,handler}),
    createSdkMcpServer: config => config,
    async *query({options}) {
      cloud.push(options);
      try {
        for (const step of steps) {
          if (typeof step === 'function') await step(options);
          else if (step instanceof Error) throw step;
          else yield step;
        }
      } finally { await closed(options); }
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
  const injected = {sdk, hasVerifiedVision:dir=>ready && dir===profile, localRun: async request => {
    requests.push(request);
    return local(request);
  }, structured:async request=>{
    requests.push(request);
    return {answer:await local(request)};
  }};
  const run = () => chat(args, injected);
  return {args, run, injected, events, permissions, requests, cloud, controller};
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

test('rate limit in the SDK errors array can trigger a single local turn', async () => {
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

const longRetry={type:'system', subtype:'api_retry', retry_delay_ms:30000, error:'rate_limit', error_status:429};
test('a long eligible retry closes Claude before starting one verified native turn',async()=>{
  for (const retry of [longRetry, {...longRetry,error:'overloaded',error_status:529},
      {...longRetry,error:'server_error',error_status:503,retry_delay_ms:5000}]) {
    const order=[];
    const t=turn([retry,()=>order.push('slept')],{
      ready:true,
      closed:async options=>{
        const latePermission=await options.canUseTool('Read',{});
        order.push(latePermission.behavior);
        await assert.rejects(options.mcpServers.jarvis.tools[0].handler({}),/stopped/);
        order.push('closed');
      },
      local: async ()=>{order.push('local');return localAnswer;},
    });
    t.args.toolDefs=()=>[{name:'screenshot',kind:'read',handler:()=>order.push('stale capture')}];
    await t.run();
    assert.deepEqual(order,['deny','closed','local']);
    assert.equal(t.requests.length,1);
    assert.equal(t.controller.signal.aborted,false);
  }
});

test('short retries, ambiguous errors, unverified models and long prompts keep Claude running',async()=>{
  for(const [retry,options,text] of [
    [{...longRetry,retry_delay_ms:4999}], [{...longRetry,error_status:403}],
    [{...longRetry,error:'unknown'}], [{...longRetry,error:'account_on_hold'}],
    [longRetry,{ready:false}], [longRetry,{enableFallback:false}],
    [longRetry,{},'x'.repeat(7001)],
  ]){
    const t=turn([retry,reply('recovered'),success('recovered')],{ready:true,...options});
    if(text)t.args.text=text;
    await t.run();
    assert.deepEqual(t.events,[{type:'text',text:'recovered'}]);
    assert.equal(t.requests.length,0);
  }
});

test('cancellation during delayed retry cleanup prevents a local turn',async()=>{
  const t=turn([longRetry],{ready:true,closed:options=>options.abortController.abort()});
  await assert.rejects(t.run(),{name:'AbortError'});
  assert.equal(t.requests.length,0);
});

test('a failed SDK shutdown prevents replay even if cleanup itself reports a network error',async()=>{
  const t=turn([longRetry],{ready:true,closed:()=>{throw Error('API Error: 503');}});
  await assert.rejects(t.run(),{noReplay:true});
  assert.equal(t.requests.length,0);
});

test('late permission replies cannot restart a stopped cloud task',async()=>{
  for(const name of ['Bash','mcp__jarvis__click']){
    let result;
    const t=turn([async options=>{result=await options.canUseTool(name,{});},longRetry],{ready:true});
    t.args.toolDefs=()=>[{name:'click',kind:'hands'}];
    t.args.askPermission=async()=>{t.controller.abort();return 'allow';};
    await assert.rejects(t.run(),{name:'AbortError'});
    assert.equal(result.behavior,'deny');
    assert.equal(t.requests.length,0);
  }
});

test('MCP callbacks, tool results, refusals and partial replies prevent late replay',async()=>{
  for(const event of [
    options=>options.mcpServers.jarvis.tools[0].handler({}),
    options=>options.canUseTool('Bash',{command:'pwd'}),
    {type:'tool_progress'}, {type:'tool_use_summary'},
    {type:'user',message:{content:[{type:'tool_result'}]}},
    {type:'assistant',message:{stop_reason:'refusal',content:[]}},
    {type:'system',subtype:'model_refusal_fallback'},
    {...longRetry,error:'oauth_org_not_allowed'},
    reply('Already started.'),
  ]){
    const t=turn([event,longRetry,failure('API Error: 503')],{ready:true});
    t.args.toolDefs=()=>[{name:'screenshot',kind:'read',handler:async()=>({content:[]})}];
    await assert.rejects(t.run(),{noReplay:true});
    assert.equal(t.requests.length,0);
  }
  await expectNoReplay([failure('API Error: 429',{permission_denials:[{tool_name:'Bash'}]})]);
  await expectNoReplay([failure('API Error: 429',{terminal_reason:'tool_deferred'})]);
});

test('Watch and Teach recognize terminal quota and long retries, without an action loop',async()=>{
  for(const steps of [
    [longRetry], [{...success(''),terminal_reason:'five_hour_line_reached'}],
    [{type:'rate_limit_event',rate_limit_info:{status:'rejected'}},failure('Limit')],
  ]){
    const t=turn(steps,{ready:true});
    const suggestion=await glance({...t.args,recent:[]},t.injected);
    assert.deepEqual(t.cloud[0].tools,[]);
    assert.equal(suggestion,localAnswer);
    assert.equal(t.requests.length,1);
    assert.deepEqual(t.requests[0].images,[t.args.imageJpeg]);
    assert.equal(t.requests[0].askPermission,undefined);
  }
  const t=turn([{...success(''),terminal_reason:'blocking_limit'}],{
    local:async()=>'NAME: test-lesson\nTITLE: Test lesson\n---\nDone.',
  });
  const lesson=await learn({...t.args,existing:[],frames:[{t:0,jpeg:t.args.imageJpeg}]},t.injected);
  assert.equal(lesson.name,'test-lesson');
  assert.equal(t.requests.length,1);
  assert.deepEqual(t.cloud[0].tools,[]);
});

test('Watch respects cancellation, disabled fallback, refusals and partial results',async()=>{
  for(const [before,enableFallback] of [
    [reply('Partial')], [{type:'system',subtype:'model_refusal_no_fallback'}],
    [reply('Account not authorized','oauth_org_not_allowed')], [()=>{},false],
    [options=>options.abortController.abort()],
  ]){
    const t=turn([before,longRetry,failure('API Error: 429')],{ready:true,enableFallback});
    await assert.rejects(glance({...t.args,recent:[]},t.injected));
    assert.equal(t.requests.length,0);
  }
});
