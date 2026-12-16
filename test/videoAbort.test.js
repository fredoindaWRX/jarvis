const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, getEventListeners } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const { compileFunction } = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

// Run the real queue and tool adapter with in-memory recordings, worker and Whisper.
function load(name, mocks) {
  const dir = path.join(__dirname, '..', 'src');
  const code = fs.readFileSync(path.join(dir, name + '.js'), 'utf8');
  const mod = {};
  compileFunction(code, ['require', 'module', '__dirname'])(key => mocks[key] ?? require(key), mod, dir);
  return mod.exports;
}

function fixture() {
  const ipcMain = new EventEmitter();
  const windows = [], jobs = [], files = new Map(), launches = [];
  class BrowserWindow {
    constructor() {
      windows.push(this);
      this.webContents = {send: (_, job) => jobs.push({
        ...job, done: result => ipcMain.emit('media:done', {sender: this.webContents}, job.id, result),
      })};
    }
    async loadFile() {}
    isDestroyed() { return !!this.closed; }
    destroy() { this.closed = true; }
  }
  const video = load('video', {
    electron: {ipcMain, app: {getPath: () => __dirname}, BrowserWindow},
    './platform': {localEngine: () => 'mock-whisper'},
    fs: {
      statSync: () => ({isFile: () => true, size: 500, mtimeMs: 1}),
      existsSync: file => file.endsWith('.bin') || files.has(file),
      mkdirSync() {},
      writeFileSync: (file, data) => files.set(file, data),
      promises: {rm: async file => files.delete(file)},
    },
    child_process: {
      execFile(_, args, {signal}, done) {
        launches.push({args, signal});
        signal.addEventListener('abort', () => done(signal.reason), {once: true});
      },
    },
  });
  return {video, windows, jobs, files, launches};
}

const file = 'mock.mp4';
const info = {duration: 10, width: 320};

test('stopping a queued video leaves the active decoder alone and preserves serialization', async () => {
  const {video, windows, jobs} = fixture();
  const first = video.watch({file});
  await tick();
  const controller = new AbortController();
  const second = video.watch({file, signal: controller.signal});
  controller.abort();
  await assert.rejects(second, {name: 'AbortError'});
  const third = video.watch({file, frames: 0});
  await tick();
  assert.equal(windows.length, 1);
  assert.equal(windows[0].isDestroyed(), false);
  jobs[0].done(info);
  await tick();
  jobs[1].done({wav: null});
  await tick();
  jobs[2].done({frames: []});
  assert.equal((await first).duration, 10);
  await tick();
  assert.equal(windows.length, 2);
  jobs[3].done(info);
  await tick();
  jobs[4].done({wav: null});
  assert.equal((await third).transcript, null);
  assert.ok(windows.every(win => win.isDestroyed()));
});

test('Stop closes the decoding window, ignores late results and releases listeners', async () => {
  const {video, windows, jobs, files} = fixture();
  const controller = new AbortController();
  const pending = video.watch({file, signal: controller.signal});
  await tick();
  jobs[0].done(info);
  await tick();
  assert.equal(jobs[1].kind, 'audio');
  controller.abort();
  await assert.rejects(pending, {name: 'AbortError'});
  assert.ok(windows[0].isDestroyed());
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  jobs[1].done({wav: Uint8Array.of(1)});
  await tick();
  assert.equal(files.size, 0);
  await assert.rejects(video.watch({file, signal: controller.signal}), {name: 'AbortError'});
  assert.equal(windows.length, 1);
});

test('watch_video passes the foreground signal to Whisper and removes unfinished audio on Stop', async () => {
  const {video, windows, jobs, files, launches} = fixture();
  const controller = new AbortController();
  const tools = load('tools', {'./video': video, './hands': {}});
  const defs = tools.build({ensureActive() {}, signal: () => controller.signal})(require('zod'));
  const pending = defs.find(d => d.name === 'watch_video').handler({path: file});
  await tick();
  jobs[0].done(info);
  await tick();
  jobs[1].done({wav: Uint8Array.of(1, 2, 3)});
  await tick();
  assert.equal(launches[0].signal, controller.signal);
  assert.match([...files.keys()][0], /\.wav$/);
  controller.abort();
  assert.equal((await pending).isError, true);
  assert.equal(files.size, 0);
  assert.deepEqual(jobs.map(job => job.kind), ['info', 'audio']);
  assert.ok(windows[0].isDestroyed());
});
