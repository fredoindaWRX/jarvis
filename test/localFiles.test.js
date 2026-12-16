const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const z = require('zod');
const {build} = require('../src/localFiles');

// Always exercise the real filesystem inside a unique, disposable workspace.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, 'raiku-files-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const dir = path.join(root, 'My project');
  const profile = path.join(root, '.config', 'Raiku');
  const memoryFile = path.join(profile, 'memory.md');
  const learned = {dir:path.join(profile, 'skills'), list:[]};
  fs.mkdirSync(dir);
  fs.mkdirSync(profile, {recursive:true});
  fs.writeFileSync(memoryFile, '# Memory\n');
  const controller = new AbortController();
  const tools = build({memoryFile, learned, text:'Search "' + dir + '".', signal:controller.signal})(z);
  const invoke = async (name, input) => {
    const result = await tools.find(t => t.name === name).handler(input);
    assert.equal(result.content[0].type, 'text');
    return {text:result.content[0].text, error:!!result.isError};
  };
  const ok = async (...args) => {
    const result = await invoke(...args);
    assert.equal(result.error, false, result.text);
    return result.text;
  };
  const denied = async (...args) => {
    const result = await invoke(...args);
    assert.equal(result.error, true, args[0] + ' should fail');
    return result.text;
  };
  const file = name => path.join(dir, name);
  const seed = (name, data) => {
    fs.mkdirSync(path.dirname(file(name)), {recursive:true});
    fs.writeFileSync(file(name), data);
    return file(name);
  };
  return {tools, dir, file, seed, ok, denied, memoryFile, learned, profile, controller};
}

test('all five tools use the externally approved file kind and structured arguments', t => {
  const {tools} = fixture(t);
  assert.deepEqual(tools.map(tool=>tool.name), ['Read','Glob','Grep','Write','Edit']);
  for (const tool of tools) {
    assert.equal(tool.kind, 'file');
    assert.equal(typeof tool.description, 'string');
    assert.ok(Object.keys(tool.shape).length > 0);
    assert.ok(!z.object(tool.shape).safeParse({}).success);
  }
});

test('create is exclusive, read is line-based, and edit preserves unaffected bytes', async t => {
  const {file, ok, denied} = fixture(t);
  const file_path = file('Notes with spaces.md');
  const content = 'First\r\nCafé 🌙\r\nLast\r\n';
  await ok('Write', {file_path, content});
  await denied('Write', {file_path, content:'overwrite'});
  assert.equal(await ok('Read', {file_path, offset:2, limit:1}), '2: Café 🌙\n[Truncated]');
  await ok('Edit', {file_path, old_string:'Café 🌙', new_string:'Coffee $&'});
  assert.equal(fs.readFileSync(file_path, 'utf8'), 'First\r\nCoffee $&\r\nLast\r\n');
  assert.deepEqual(fs.readdirSync(path.dirname(file_path)), ['Notes with spaces.md']);
});

test('edits reject ambiguous or missing matches, deletion and invalid arguments', async t => {
  const {seed, denied} = fixture(t);
  const file_path = seed('sample.md', 'aaa');
  for (const old_string of ['aa','a','no such match','']) {
    await denied('Edit', {file_path, old_string, new_string:'change'});
  }
  await denied('Edit', {file_path, old_string:'aaa', new_string:''});
  await denied('Read', {file_path, offset:-1});
  await denied('Read', {file_path, unexpected:'extra'});
  assert.equal(fs.readFileSync(file_path, 'utf8'), 'aaa');
});

test('profile access is confined to memory and Markdown skills, including first skill creation', async t => {
  const {memoryFile, profile, learned, ok, denied} = fixture(t);
  const file_path = path.join(learned.dir, 'new-task.md');
  await ok('Edit', {file_path:memoryFile, old_string:'# Memory',new_string:'# Memory\nPrefers short responses.'});
  await ok('Write', {file_path,content:'# Task\nShow a dashboard.'});
  assert.match(await ok('Read',{file_path:memoryFile}), /Prefers short/);
  assert.match(await ok('Glob',{path:learned.dir, pattern:'*.md'}), /new-task\.md/);
  assert.match(await ok('Grep',{path:learned.dir, pattern:'dashboard'}), /new-task\.md:2/);
  await denied('Write',{file_path:path.join(learned.dir,'new-task.js'), content:'x'});
  await denied('Write',{file_path:path.join(profile,'settings.json'), content:'{}'});
});

test('bounded wildcard search and literal grep match only eligible files', async t => {
  const {dir, seed, ok, denied} = fixture(t);
  seed('a.md', 'Hello .* [a-z]');
  seed('sub/b.md', 'Hello other');
  seed('sub/deep/c.txt', 'HELLO .*');
  seed('node_modules/x.md', 'HELLO .*');
  seed('.git/private.md', 'HELLO .*');
  seed('passwords.md', 'HELLO .*');
  seed('auth.json', 'HELLO .*');
  seed('sub/note.md', 'secret=hidden-marker\nHELLO .*');
  const files = await ok('Glob', {path:dir,pattern:'**/?.md'});
  assert.match(files, /a\.md/);
  assert.match(files, /b\.md/);
  assert.doesNotMatch(files, /c\.txt|node_modules|private\.md/);
  assert.doesNotMatch(await ok('Glob',{path:dir,pattern:'*.md'}), /sub|passwords/);
  const lines = await ok('Grep',{path:dir,pattern:'hello .*', ignore_case:true});
  assert.match(lines, /a\.md:1/);
  assert.match(lines, /c\.txt:1/);
  assert.doesNotMatch(lines, /b\.md|passwords|auth\.json|node_modules|private\.md|note\.md|hidden-marker/);
  assert.doesNotMatch(await ok('Grep',{path:dir,pattern:'HELLO', glob:'**/*.md'}), /c\.txt/);
  for (const pattern of ['../**/*','/**/file.txt','**/**/**','*.{md,txt}','[abc].txt']) {
    await denied('Glob',{path:dir,pattern});
  }
});

test('absolute path and text validation rejects traversal, hidden entries, binary and secret material', async t => {
  const {dir,seed,file,denied} = fixture(t);
  seed('plain.txt','ordinary text');
  const unsafe = [
    'relative.txt', dir + path.sep + '..' + path.sep + 'plain.txt', file('plain.txt:stream.txt'),
    seed('.ssh/config.txt','x'), seed('private-key.txt','x'), seed('credentials.json','{}'),
    seed('image.png','fake'), seed('binary.txt',Buffer.from([65,0,66])),
    seed('bad.txt',Buffer.from([255,254])), seed('settings.txt','api_key: hidden-marker'),
    seed('archive.log','-----BEGIN PRIVATE KEY-----\nhidden-marker'),
  ];
  for (const file_path of unsafe) {
    assert.doesNotMatch(await denied('Read',{file_path}), /hidden-marker/);
  }
  for (const content of ['passWord = hidden-marker', 'hello\0world', 'Bearer hidden-marker']) {
    await denied('Write',{file_path:file('bad.md'),content});
  }
  assert.ok(!fs.existsSync(file('bad.md')));
});

test('simulated hard-link and junction metadata blocks reads, searches and writes', async t => {
  const {dir, file, seed, ok, denied} = fixture(t);
  const original = seed('data/original.txt','plain data');
  const other = seed('other.txt','plain data');
  const linked = file('linked');
  fs.mkdirSync(linked);
  // Some Windows environments forbid making real links. Keep the file handles
  // real, and simulate the metadata returned for the two linked paths.
  const lstat = fs.promises.lstat;
  t.mock.method(fs.promises, 'lstat', async p => {
    const info = await lstat(p);
    if (p === original || p === other) info.nlink = 2;
    if (p === linked) info.isSymbolicLink = () => true;
    return info;
  });
  await denied('Read',{file_path:file('other.txt')});
  await denied('Edit',{file_path:original,old_string:'plain',new_string:'changed'});
  await denied('Write',{file_path:file('linked/inserted.txt'),content:'new'});
  await denied('Glob',{path:file('linked'),pattern:'**/*'});
  assert.doesNotMatch(await ok('Grep',{path:dir,pattern:'plain'}), /plain data/);
  assert.ok(!fs.existsSync(file('linked/inserted.txt')));
});

test('size and output limits keep large files and search results out of context', async t => {
  const {dir, seed, ok, denied} = fixture(t);
  await denied('Read',{file_path:seed('oversized.txt','x'.repeat(256*1024+1))});
  const file_path=seed('repeated.txt', ('alpha'+ 'x'.repeat(300)+'\n').repeat(400));
  const content=await ok('Read',{file_path});
  assert.ok(content.length < 6100);
  assert.match(content,/Truncated/);
  const matches=await ok('Grep',{path:dir,pattern:'alpha'});
  assert.ok(matches.length < 6100);
  assert.match(matches,/limit reached/);
});

test('a cancelled request cannot read or modify files', async t => {
  const {controller, seed, file, denied} = fixture(t);
  const file_path = seed('existing.txt','before');
  controller.abort();
  await denied('Read',{file_path});
  await denied('Edit',{file_path,old_string:'before',new_string:'after'});
  await denied('Write',{file_path:file('created.txt'),content:'after'});
  assert.equal(fs.readFileSync(file_path,'utf8'),'before');
  assert.ok(!fs.existsSync(file('created.txt')));
});
