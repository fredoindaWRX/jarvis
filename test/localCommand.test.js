const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const z = require('zod');
const {build, preview} = require('../src/localCommand');

function fixture(t, injected = {}) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, 'raiku-check-')));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  const controller = new AbortController();
  const [tool] = build({signal: controller.signal}, injected)(z);
  const git = path.join(cwd, '.git');
  fs.mkdirSync(path.join(git, 'refs', 'heads'), {recursive: true});
  fs.mkdirSync(path.join(git, 'objects'));
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(git, 'config'), '[core]\n  bare = false\n');
  return {cwd, git, controller, tool, check: (program, ...args) => tool.handler({program, args, cwd})};
}
const text = result => result.content[0].text;

test('command definition and exact permission preview match the executed program, folder and arguments', async t => {
  let call;
  const {tool, cwd} = fixture(t, {run: async (exe, args, opts) => {
    call = {exe, args, opts};
    return {stdout: 'ok', stderr: 'a warning'};
  }});
  assert.equal(tool.name, 'run_command');
  assert.equal(tool.kind, 'command');
  const input = z.strictObject(tool.shape).parse({program: 'git', args: ['diff', '--cached'], cwd});
  const summary = tool.preview(input);
  assert.equal(summary, preview(input));
  assert.equal(call, undefined);
  assert.equal(text(await tool.handler(input)), 'ok\nStderr: a warning');
  const {exe, args, opts} = call;
  assert.ok(path.isAbsolute(exe));
  assert.equal(summary, 'Executable: ' + exe + '\nArguments: ' + JSON.stringify(args) + '\nFolder: ' + opts.cwd);
  assert.deepEqual(args, ['diff', '--cached', '--stat', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--']);
  assert.equal(opts.shell, false);
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.env.GIT_OPTIONAL_LOCKS, '0');
  assert.equal(opts.env.GIT_ALLOW_PROTOCOL, 'none');
  assert.equal(opts.env.NODE_OPTIONS, undefined);
  assert.equal(opts.env.ANTHROPIC_API_KEY, undefined);
  assert.ok(opts.maxBuffer <= 16384);
  assert.ok(opts.signal instanceof AbortSignal);
});

test('invalid requests are refused both before approval and at execution', async t => {
  let calls = 0;
  const {cwd, tool} = fixture(t, {run: () => { calls++; }});
  for (const request of [
    {program:'cmd', args:['/c','dir']}, {program:'sh', args:['-c','pwd']},
    {program:'sudo'}, {program:'powershell'}, {program:'bash'},
    {program:'rm'}, {program:'git',args:['reset','--hard']}, {program:'git',args:['clean']},
    {program:'git',args:['config']}, {program:'git',args:['diff','--output=x']},
    {program:'git',args:['log','--format=%B']}, {program:'git',args:['fetch']},
    {program:'node',args:['-e','anything']}, {program:'python',args:['-c','anything']},
    {program:'git',args:['status',';']}, {program:'git',args:['status && dir']},
    {program:'git',args:['status','--short','--help']}, {program:'dir',args:['..']},
    {program:'ls',cwd:path.join(cwd,'.ssh')}, {program:'ls',cwd:'../outside'},
    {program:'dir',cwd:cwd+'\nanything'}, {program:'dir',cwd:cwd+'\u202eanything'},
    {program:'ls',env:{PATH:cwd}}, {program:'pwd',command:'other'},
    {program:path.join(cwd,'git'),args:['status']}, {program:'git',args:'status'},
  ]) {
    const input = {cwd, ...request};
    assert.throws(() => preview(input));
    assert.equal((await tool.handler(input)).isError, true);
  }
  assert.equal(calls, 0);
});

test('directory checks never invoke a shell, open file contents, or list private entries', async t => {
  let calls = 0;
  const {cwd, check} = fixture(t, {run: () => { calls++; }});
  for (const name of ['readme.txt','.env','credentials.json','private.key','api-token.txt']) {
    fs.writeFileSync(path.join(cwd, name), 'dummy content');
  }
  assert.equal(text(await check('pwd')), cwd);
  assert.equal(text(await check('ls')), 'readme.txt');
  assert.equal(text(await check('dir')), 'readme.txt');
  assert.equal(calls, 0);
});

test('git status, diff and log are metadata checks and never return a patch or commit body', async t => {
  const calls = [];
  const {check} = fixture(t, {run: async (file, args) => {
    calls.push(args);
    return {stdout: 'readme.md\n.env\n M credentials.json\nTOKEN=dummy\n'};
  }});
  for (const method of ['status', 'diff', 'log']) {
    const result = await check('git', method);
    assert.equal(result.isError, false);
    assert.match(text(result), /readme.md/);
    assert.doesNotMatch(text(result), /credentials|\.env|dummy/);
  }
  assert.ok(calls[0].includes('--short'));
  assert.ok(calls[1].includes('--stat'));
  assert.ok(calls[2].includes('--format=%h %as'));
});

test('untrusted Git filter and external config are refused without starting Git', async t => {
  let calls = 0;
  const {git, check} = fixture(t, {run: () => { calls++; }});
  for (const config of ['[filter "lfs"]\n', '[includeIf "gitdir:foo"]\n', '[Include]\n']) {
    fs.writeFileSync(path.join(git, 'config'), config);
    assert.equal((await check('git', 'status')).isError, true);
  }
  assert.equal(calls, 0);
});

test('cancellation and timeout stop an in-flight request', async t => {
  const keepAlive = setInterval(() => {}, 500);
  t.after(() => clearInterval(keepAlive));
  for (const cancel of [false, true]) {
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const {controller, check} = fixture(t, {
      timeoutMs: cancel ? 5000 : 50,
      run: async (_, args, {signal}) => new Promise((resolve, reject) => {
        started();
        signal.addEventListener('abort', () => reject(signal.reason), {once:true});
      }),
    });
    const pending = check('git', '--version');
    if (cancel) { await ready; controller.abort(); }
    const result = await pending;
    assert.equal(result.isError, true);
    assert.match(text(result), cancel ? /cancelled/ : /timed out/);
  }
});

test('large output, process failures and pre-cancelled commands are bounded', async t => {
  let calls = 0;
  const {controller, check} = fixture(t, {run: async () => {
    calls++;
    if (calls === 1) return {stdout: 'a'.repeat(50000), stderr: 'b'.repeat(50000)};
    if (calls === 2) throw Object.assign(new Error('private'), {code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'});
    throw Object.assign(new Error('private'), {code: 2, stderr: 'token=dummy'});
  }});
  assert.ok(text(await check('git', '--version')).length < 33000);
  assert.match(text(await check('git', '--version')), /size limit/);
  assert.doesNotMatch(text(await check('git', '--version')), /dummy|private/);
  controller.abort();
  assert.match(text(await check('git', '--version')), /cancelled/);
  assert.equal(calls, 3);
});

test('isolated Git checkout reports actual status without creating an index or exposing secrets', async t => {
  const {git, cwd, check} = fixture(t);
  fs.writeFileSync(path.join(cwd, 'readme.md'), 'a local file');
  fs.writeFileSync(path.join(cwd, '.env'), 'test');
  assert.match(text(await check('git', '--version')), /^git version /);
  const result = await check('git', 'status');
  assert.equal(result.isError, false, text(result));
  assert.match(text(result), /readme\.md/);
  assert.doesNotMatch(text(result), /\.env|a local file/);
  assert.equal(fs.existsSync(path.join(git, 'index')), false);
});
