// Watching a recording: still frames from the picture, and the words from the sound, both with timestamps.
// Everything happens on this PC: the app's own engine decodes the file and the bundled Whisper turns speech into text.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const {localEngine} = require('./platform');
const MAX_BYTES = 1.5 * 1024 ** 3;
const whisperDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'whisper') : path.join(__dirname, '..', 'vendor', 'whisper'));
const cacheDir = () => path.join(app.getPath('userData'), 'video-cache');

let worker = null;
let jobSeq = 0;
const jobs = new Map();
ipcMain.on('media:done', (_e, id, result) => {
  const job = jobs.get(id);
  if (!job || !worker || _e.sender !== worker.webContents) return;
  if (result && result.error) job.reject(new Error(result.error)); else job.resolve(result);
});

// A queued request may be stopped while another turn still owns the decoder.
// Only the active watchNow() closes its worker.
async function waitFor(promise, signal) {
  if (!signal) return promise;
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([promise, stopped]); }
  finally { signal.removeEventListener('abort', cancel); }
}

async function getWorker() {
  if (worker && !worker.isDestroyed()) return worker;
  worker = new BrowserWindow({
    show: false, width: 640, height: 360,
    webPreferences: { preload: path.join(__dirname, 'media', 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  await worker.loadFile(path.join(__dirname, 'media', 'worker.html'));
  return worker;
}
async function run(kind, params, signal) {
  signal?.throwIfAborted();
  const win = await waitFor(getWorker(), signal);
  signal?.throwIfAborted();
  const id = ++jobSeq;
  let timer;
  try {
    return await waitFor(new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out decoding the recording.')), 120000);
      jobs.set(id, { resolve, reject });
      win.webContents.send('media:job', { id, kind, ...params });
    }), signal);
  } finally {
    clearTimeout(timer);
    jobs.delete(id);
  }
}
function closeWorker() {
  if (worker && !worker.isDestroyed()) worker.destroy();
  worker = null;
}

const clock = (s) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0');
};

function whisper(wavFile, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const exe = localEngine(whisperDir(), 'whisper-cli');
    const model = path.join(whisperDir(), 'ggml-small.en-q5_1.bin');
    if (!exe || !fs.existsSync(model)) return reject(new Error('The speech recogniser is missing from this copy of Raiku.'));
    const threads = String(Math.max(2, Math.min(12, os.cpus().length - 2)));
    execFile(exe, ['-m', model, '-f', wavFile, '-l', 'en', '-t', threads, '-np'], { signal, cwd: whisperDir(), windowsHide: true, timeout: 45 * 60_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (err) return reject(new Error('The speech recogniser failed on this recording.'));
      const lines = [];
      for (const raw of String(stdout).split(/\r?\n/)) {
        const m = /^\[(\d+):(\d+):(\d+)\.\d+ --> [^\]]+\]\s*(.*)$/.exec(raw.trim());
        if (!m) continue;
        const text = m[4].replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim(); // drops [BLANK_AUDIO], (music) and the like
        if (text) lines.push({ t: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]), text });
      }
      resolve(lines);
    });
  });
}

/**
 * Returns { duration, hasPicture, transcript: [{t, text}] | null, frames: [{time, jpeg}] } for the part of the
 * recording between `start` and `end` seconds (the whole of it by default). The words of a file are worked out once
 * and remembered, so asking again about another part is quick. `note(text)` reports progress.
 */
let queue = Promise.resolve();
function watch(args) { // one recording at a time
  const next = waitFor(queue, args.signal).then(() => watchNow(args));
  queue = Promise.allSettled([queue, next]).then(() => {});
  return next;
}
async function watchNow({ file, start, end, frames = 16, note = () => {}, signal }) {
  signal?.throwIfAborted();
  file = path.resolve(String(file));
  let stat;
  try { stat = fs.statSync(file); } catch { throw new Error('There is no file at ' + file); }
  if (!stat.isFile()) throw new Error(file + ' is a folder, not a recording.');
  if (stat.size > MAX_BYTES) throw new Error('That recording is larger than 1.5 GB, which is more than I can take in at once.');
  const url = pathToFileURL(file).href;
  try {
    const info = await run('info', { url }, signal);
    signal?.throwIfAborted();
    const duration = Number.isFinite(info.duration) ? info.duration : 0;
    const from = Math.min(Math.max(0, Number(start) || 0), duration);
    const to = Math.min(end == null ? duration : Math.max(from, Number(end) || 0), duration);

    fs.mkdirSync(cacheDir(), { recursive: true });
    const key = crypto.createHash('sha1').update(file + '|' + stat.size + '|' + stat.mtimeMs).digest('hex');
    const cached = path.join(cacheDir(), key + '.json');
    let transcript = null;
    if (fs.existsSync(cached)) {
      transcript = JSON.parse(fs.readFileSync(cached, 'utf8'));
    } else {
      note('Listening to the recording (' + clock(duration) + ' long)' + (duration > 240 ? '; this one will take a few minutes…' : '…'));
      const { wav } = await run('audio', { url }, signal);
      signal?.throwIfAborted();
      if (wav) {
        const wavFile = path.join(cacheDir(), key + '.wav');
        try {
          fs.writeFileSync(wavFile, Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
          transcript = await whisper(wavFile, signal);
        } finally {
          await fs.promises.rm(wavFile, { force: true });
        }
        signal?.throwIfAborted();
        fs.writeFileSync(cached, JSON.stringify(transcript));
      }
    }

    let stills = [];
    const count = Math.max(0, Math.min(30, Math.round(Number(frames) || 0)));
    if (info.width && count) {
      note('Looking at the picture…');
      const span = to - from;
      const times = Array.from({ length: count }, (_, i) => from + span * (i + 0.5) / count);
      stills = (await run('frames', { url, times, width: span <= 90 ? 1280 : 800 }, signal)).frames;
    }
    signal?.throwIfAborted();
    return {
      duration, from, to, hasPicture: !!info.width,
      transcript: transcript ? transcript.filter((l) => l.t >= from - 1 && l.t <= to + 1) : null,
      frames: stills.map((f) => ({ time: f.time, jpeg: Buffer.from(f.jpeg.buffer, f.jpeg.byteOffset, f.jpeg.byteLength) })),
    };
  } finally {
    closeWorker(); // frees the decoded file
  }
}

module.exports = { watch, clock };
