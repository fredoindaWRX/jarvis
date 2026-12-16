const { app, BrowserWindow, ipcMain, Tray, Menu, globalShortcut, screen, desktopCapturer, powerMonitor, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, execFile } = require('child_process');
const agent = require('./agent');
const hands = require('./hands');
const tools = require('./tools');
const teach = require('./teach');
const pkg = require('../package.json');

if (!app.requestSingleInstanceLock()) app.quit();

const SIZES = { orb: [96, 96], toast: [400, 132], panel: [420, 620] };
const WATCH_EVERY_MS = 60_000;
const UPDATE_EVERY_MS = 30 * 60_000;

let win, tray, voiceProc;
let state = 'orb';
let anchor = null; // bottom-right corner of the window, kept fixed across sizes
let busy = false;
let abortController = null;
let lastGlance = null;
let signInWarned = false;
const recentSuggestions = [];
const pendingPermissions = new Map();
let permissionSeq = 0;
let handsActive = false;   // Jarvis has been allowed to work the mouse and keyboard for the task in hand
let turnDisplayId = null;  // the screen he is working on during this reply
let teachAfterTurn = false;

// ---------- settings ----------
const userDir = () => app.getPath('userData');
const settingsFile = () => path.join(userDir(), 'settings.json');
const memoryFile = () => path.join(userDir(), 'memory.md');
const voiceDir = () => path.join(userDir(), 'voice');
let settings = { watch: false, includeScreen: true, speak: true, wakeWord: true, openAtLogin: true, paused: false, sessionId: null, anchor: null, alwaysAllow: [] };

function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {}
}
function saveSettings() {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {}
}
function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  if (key === 'openAtLogin' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!value });
  if (key === 'wakeWord' || key === 'paused' || key === 'speak') syncWakeFlag();
  emit({ type: 'settings', settings });
  buildTray();
}

const emit = (data) => { if (win && !win.isDestroyed()) win.webContents.send('event', data); };

// ---------- window ----------
function applyState(next, focus = false) {
  state = next;
  const [w, h] = SIZES[next];
  const area = screen.getDisplayNearestPoint({ x: anchor.right - 10, y: anchor.bottom - 10 }).workArea;
  const x = Math.min(Math.max(anchor.right - w, area.x), area.x + area.width - w);
  const y = Math.min(Math.max(anchor.bottom - h, area.y), area.y + area.height - h);
  win.setBounds({ x, y, width: w, height: h });
  emit({ type: 'state', state });
  if (focus) { win.show(); win.focus(); } else if (!win.isVisible()) win.showInactive();
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  anchor = settings.anchor || { right: area.x + area.width - 24, bottom: area.y + area.height - 24 };
  win = new BrowserWindow({
    width: 96, height: 96, frame: false, transparent: true, resizable: false, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: false, show: false, fullscreenable: false, maximizable: false,
    icon: path.join(__dirname, 'ui', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setContentProtection(true); // Windows leaves Jarvis out of screen captures, so he never has to hide for one
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => applyState('orb'));
}

// ---------- screen ----------
// A picture of one screen (the one the pointer is on, unless a display is named), with the way to turn a point
// of the picture into a point of the real screen and back.
async function captureView(displayId) {
  const display = screen.getAllDisplays().find((d) => d.id === displayId) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const pxW = display.size.width * display.scaleFactor;
  const pxH = display.size.height * display.scaleFactor;
  const scale = Math.min(1, 1600 / pxW);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(pxW * scale), height: Math.round(pxH * scale) } });
  const src = sources.find((s) => s.display_id === String(display.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) return null;
  const k = src.thumbnail.getSize().width / display.size.width; // picture pixels per screen unit
  return {
    image: src.thumbnail,
    display,
    toScreen: (x, y) => screen.dipToScreenPoint({ x: display.bounds.x + x / k, y: display.bounds.y + y / k }),
    toImage: (sx, sy) => { const p = screen.screenToDipPoint({ x: sx, y: sy }); return { x: (p.x - display.bounds.x) * k, y: (p.y - display.bounds.y) * k }; },
  };
}
async function captureScreen() {
  const view = await captureView();
  return view ? view.image : null;
}

// Rough "did the screen change" measure: mean pixel difference of two tiny copies.
function fingerprint(image) { return image.resize({ width: 48, height: 27, quality: 'good' }).toBitmap(); }
function difference(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// ---------- chat ----------
function askPermission(tool, summary) {
  return new Promise((resolve) => {
    const id = ++permissionSeq;
    pendingPermissions.set(id, { resolve, tool });
    win.setIgnoreMouseEvents(false); // the card has to be clickable, even in the middle of a task
    if (state !== 'panel') applyState('panel', true);
    emit({ type: 'permission', id, tool, summary, canAlways: tool !== 'Bash' && tool !== 'PowerShell' });
  }).then((answer) => {
    if (tool === 'hands' && (answer === 'task' || answer === 'allow')) beginHands();
    else if (handsActive) tuckAway();
    return answer;
  });
}

// ---------- working the mouse and keyboard ----------
function stopNow() {
  if (abortController) abortController.abort();
  denyAllPending();
}
function tuckAway() {
  applyState('orb');
  win.blur();                      // the approval click gave Jarvis the keyboard; give it back
  win.setIgnoreMouseEvents(true);  // his own clicks must fall through the orb
}
function beginHands() {
  tuckAway();
  if (handsActive) return;
  handsActive = true;
  globalShortcut.register('Escape', stopNow);
}
function endHands() {
  if (!handsActive) return;
  handsActive = false;
  globalShortcut.unregister('Escape');
  win.setIgnoreMouseEvents(false);
  applyState('panel');
}
const toolDefs = tools.build({
  look: async (screenNumber) => {
    const displays = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x);
    const asked = displays[Math.round(Number(screenNumber)) - 1];
    const view = await captureView(asked ? asked.id : turnDisplayId);
    if (!view) return null;
    turnDisplayId = view.display.id;
    const size = view.image.getSize();
    return { jpeg: view.image.toJPEG(75), width: size.width, height: size.height, toScreen: view.toScreen,
      screen: displays.findIndex((d) => d.id === view.display.id) + 1, screens: displays.length };
  },
  note: (text) => emit({ type: 'note', text }),
  teachAfterThisReply: () => { teachAfterTurn = true; },
  // Esc is the user's stop key while Jarvis works; when he needs to press it himself it is handed back for a moment.
  pressingEscape: async (isEscape, press) => {
    const lend = isEscape && handsActive;
    if (lend) globalShortcut.unregister('Escape');
    try { await press(); } finally { if (lend && handsActive) globalShortcut.register('Escape', stopNow); }
  },
});

// ---------- being shown a task ----------
const learned = () => teach.skills(path.join(userDir(), 'skills'));
const recorder = teach.recorder({
  captureView: () => captureView(),
  isOwnWindow: (sx, sy) => {
    const p = screen.screenToDipPoint({ x: sx, y: sy });
    const b = win.getBounds();
    return p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
  },
  fingerprint: (image) => fingerprint(image),
  difference: (a, b) => difference(a, b),
});
let lesson = null;      // pictures of a task just shown, waiting to be learned from
let lessonTimer = null;
let teachTimer = null;

function startTeaching() {
  if (recorder.active || lesson || busy) return;
  stopSpeech();
  emit({ type: 'quiet' });
  applyState('orb');
  recorder.start();
  emit({ type: 'teach', on: true });
  if (settings.speak) say("Go ahead, I'm watching. Say Jarvis, or click me, when you're done.");
  teachTimer = setTimeout(() => stopTeaching(false), 5 * 60_000);
}
// Ends the watching. With waitForWords, what the user says next (they have just said "Jarvis") goes along as a remark.
async function stopTeaching(waitForWords) {
  if (!recorder.active || lesson) return;
  clearTimeout(teachTimer);
  lesson = { frames: null };
  lesson.frames = await recorder.stop();
  emit({ type: 'teach', on: false });
  applyState('panel', true);
  if (waitForWords) lessonTimer = setTimeout(() => learnLesson(''), 12_000);
  else learnLesson('');
}
async function learnLesson(remark) {
  if (!lesson || !lesson.frames || busy) return;
  clearTimeout(lessonTimer);
  const frames = lesson.frames;
  lesson = null;
  if (!frames.some((f) => f.click) && frames.length < 3) {
    emit({ type: 'text', text: "I was watching, but nothing happened on screen. Press TEACH and show me again when you're ready." });
    return;
  }
  busy = true;
  emit({ type: 'busy', busy: true });
  emit({ type: 'note', text: 'Going over what you showed me…' });
  try {
    const skill = await agent.learn({ frames, note: remark, existing: learned().list() });
    if (!skill) emit({ type: 'text', text: "I watched, but I couldn't make out a task I could repeat. Show me again, a little slower?" });
    else {
      learned().save(skill.name, skill.title, skill.body);
      emit({ type: 'text', text: `Got it. I've learned "${skill.title}". Ask me to do it whenever you like, and correct me if I have a step wrong.` });
      emit({ type: 'detail', text: skill.body });
    }
  } catch (err) {
    emit({ type: 'error', message: String(err && err.message ? err.message : err) });
  } finally {
    busy = false;
    emit({ type: 'busy', busy: false });
  }
}
function denyAllPending() {
  for (const [, p] of pendingPermissions) p.resolve('deny');
  pendingPermissions.clear();
}

async function sendChat(text) {
  text = String(text || '').trim();
  if (recorder.active) { await stopTeaching(true); if (text) learnLesson(text); return; } // words that end a lesson are a remark on it
  if (lesson) { if (lesson.frames) learnLesson(text); return; }
  if (!text || busy) return;
  busy = true;
  emit({ type: 'user', text });
  emit({ type: 'busy', busy: true });
  abortController = new AbortController();
  try {
    let imageJpeg = null;
    if (settings.includeScreen) {
      const shot = await captureScreen().catch(() => null);
      if (shot && !shot.isEmpty()) imageJpeg = shot.toJPEG(72);
    }
    const run = (sessionId) => agent.chat({
      text, imageJpeg, sessionId, memoryFile: memoryFile(), alwaysAllow: settings.alwaysAllow, askPermission, abortController,
      toolDefs, learned: { dir: learned().dir, list: learned().list() },
      emit: (ev) => {
        if (ev.type === 'session') { settings.sessionId = ev.sessionId; saveSettings(); } else emit(ev);
      },
    });
    try {
      await run(settings.sessionId);
    } catch (err) {
      if (abortController.signal.aborted) throw err;
      if (!settings.sessionId) throw err;
      settings.sessionId = null; // the old conversation could not be resumed; start a fresh one
      await run(null);
    }
  } catch (err) {
    if (!abortController.signal.aborted) emit({ type: 'error', message: String(err && err.message ? err.message : err) });
  } finally {
    denyAllPending();
    endHands();
    turnDisplayId = null;
    busy = false;
    emit({ type: 'busy', busy: false });
    if (teachAfterTurn) { teachAfterTurn = false; startTeaching(); }
  }
}

// ---------- watch mode ----------
async function watchTick() {
  if (!settings.watch || settings.paused || busy || recorder.active || lesson) return;
  if (powerMonitor.getSystemIdleTime() > 120) return; // nobody at the keyboard
  try {
    const shot = await captureScreen();
    if (!shot || shot.isEmpty()) return;
    const print = fingerprint(shot);
    if (difference(print, lastGlance) < 3) return; // screen looks the same as last time
    lastGlance = print;
    const suggestion = await agent.glance({ imageJpeg: shot.toJPEG(70), memoryFile: memoryFile(), recent: recentSuggestions });
    if (!suggestion || !settings.watch) return;
    signInWarned = false;
    recentSuggestions.push(suggestion);
    if (recentSuggestions.length > 6) recentSuggestions.shift();
    if (state === 'orb') applyState('toast');
    emit({ type: 'suggestion', text: suggestion });
  } catch (err) {
    // A failed glance is never shown as a suggestion; sign-in trouble is reported once.
    if (err && err.signIn && !signInWarned) {
      signInWarned = true;
      emit({ type: 'error', message: 'Watch mode is waiting: Jarvis is not signed in to Claude. Open a terminal, run "claude auth login", sign in, and it will carry on by itself.' });
    }
    console.error('watch:', err);
  }
}

// ---------- voice ----------
function syncWakeFlag() {
  const file = path.join(voiceDir(), 'wake.on');
  try {
    if (settings.wakeWord && !settings.paused) fs.writeFileSync(file, '1'); else fs.rmSync(file, { force: true });
  } catch {}
  // reply.on: Jarvis answers the wake word aloud, so the listener waits for him to finish before it listens.
  const reply = path.join(voiceDir(), 'reply.on');
  try {
    if (settings.speak) fs.writeFileSync(reply, '1'); else fs.rmSync(reply, { force: true });
  } catch {}
}
// Windows' own recogniser only finds where a sentence starts and ends; Whisper, running on this PC, works out the words.
// Resolves to Whisper's words, or to the recogniser's guess when Whisper is missing or fails.
const whisperDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'whisper') : path.join(__dirname, '..', 'vendor', 'whisper'));
function transcribe(wavFile, fallback) {
  return new Promise((resolve) => {
    const exe = path.join(whisperDir(), 'whisper-cli.exe');
    const model = path.join(whisperDir(), 'ggml-small.en-q5_1.bin');
    if (!fs.existsSync(exe) || !fs.existsSync(model)) return resolve(fallback);
    const threads = String(Math.max(2, Math.min(8, os.cpus().length)));
    const args = ['-m', model, '-f', wavFile, '-l', 'en', '-t', threads, '-nt', '-np', '--prompt', 'Jarvis.'];
    execFile(exe, args, { cwd: whisperDir(), windowsHide: true, timeout: 30000 }, (err, stdout) => {
      if (err) return resolve(fallback);
      // Whisper marks silence and noises in brackets, such as [BLANK_AUDIO] or (keyboard clicking).
      resolve(String(stdout).replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim());
    });
  });
}
function startVoice() {
  fs.mkdirSync(voiceDir(), { recursive: true });
  fs.rmSync(path.join(voiceDir(), 'listen.flag'), { force: true });
  syncWakeFlag();
  const script = path.join(__dirname, 'voice.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  voiceProc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-FlagDir', voiceDir()], { windowsHide: true });
  let buffer = '';
  voiceProc.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === 'WAKE') {
        if (recorder.active) stopTeaching(true); // "Jarvis" ends a lesson; what is said next is a remark on it
        applyState('panel', true);
        stopSpeech(); // being called cuts off whatever he was saying
        emit({ type: 'quiet' });
        if (settings.speak) say('Yes?');
      }
      else if (line === 'LISTENING') emit({ type: 'voice', status: 'listening' });
      else if (line === 'NONE') { emit({ type: 'voice', status: 'idle' }); if (lesson && lesson.frames) learnLesson(''); }
      else if (line.startsWith('TEXT:')) { emit({ type: 'voice', status: 'idle' }); sendChat(line.slice(5)); }
      else if (line.startsWith('HEARD:')) {
        emit({ type: 'voice', status: 'transcribing' });
        transcribe(path.join(voiceDir(), 'heard.wav'), line.slice(6)).then((words) => { emit({ type: 'voice', status: 'idle' }); sendChat(words); });
      }
      else if (line.startsWith('ERROR:')) emit({ type: 'voice', status: 'error', message: line.slice(6) });
    }
  });
  voiceProc.on('error', () => {});
}

// ---------- speech: a natural voice made on this PC by Piper; the Windows voice is the fallback ----------
const PIPER_VOICE = 'en_GB-alan-medium.onnx';
const piperDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'piper') : path.join(__dirname, '..', 'vendor', 'piper'));
const speechDir = () => path.join(userDir(), 'speech');
let piper = null; // stays running so the voice is loaded once, not per sentence
let speechQueue = []; // sentences given to Piper that have not come back as sound yet

function startPiper() {
  const exe = path.join(piperDir(), 'piper.exe');
  const model = path.join(piperDir(), PIPER_VOICE);
  if (!fs.existsSync(exe) || !fs.existsSync(model)) return null;
  fs.rmSync(speechDir(), { recursive: true, force: true });
  fs.mkdirSync(speechDir(), { recursive: true });
  const proc = spawn(exe, ['--model', model, '--output_dir', speechDir()], { cwd: piperDir(), windowsHide: true });
  const failed = () => {
    if (piper !== proc) return; // stopped on purpose
    piper = null;
    const unsaid = speechQueue.filter((s) => !s.tag).map((s) => s.text).join(' ');
    speechQueue = [];
    reading = null;
    if (unsaid) emit({ type: 'say', text: unsaid });
  };
  let buffer = '';
  proc.stdout.on('data', (chunk) => { // one line per finished sentence: the path of its sound file
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const file = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (piper !== proc || !file) continue;
      const said = speechQueue.shift();
      try { emit({ type: 'audio', wav: fs.readFileSync(file), tag: said ? said.tag : null }); } catch {}
      fs.rm(file, { force: true }, () => {});
    }
  });
  proc.stderr.resume();
  proc.stdin.on('error', () => {});
  proc.on('error', failed);
  proc.on('exit', failed);
  return proc;
}
function say(text) {
  const sentences = String(text || '').split(/\n+|(?<=[.!?:])\s+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
  if (!sentences.length || readingState()) return; // while he reads a page aloud, his own replies stay on screen only
  if (!piper) piper = startPiper();
  if (!piper) { emit({ type: 'say', text: sentences.join(' ') }); return; }
  for (const sentence of sentences) {
    speechQueue.push({ text: sentence, tag: null });
    piper.stdin.write(sentence + '\n');
  }
}
function stopSpeech() {
  reading = null;
  if (!piper || !speechQueue.length) return;
  const proc = piper; // the quickest way to drop sentences it has not made yet
  piper = null;
  speechQueue = [];
  proc.kill();
}

// ---------- reading a web page aloud, with the browser highlighting each word ----------
// The Jarvis Reader browser extension talks to this small server, which only this PC can reach.
// It sends the sentences of the open page; Jarvis speaks them and reports which one is sounding now,
// and the extension highlights it and scrolls along.
//   GET  /poll  -> { reading, want }   asked a few times a second by the visible browser tab
//   POST /read  { sentences: [..] }    the tab hands over its text; reading starts
//   POST /stop                         stop reading
//   POST /page  { from: 'visible' | 'top' }   Jarvis himself asks the open tab to start (waits for the answer)
const BRIDGE_PORT = 47821;
let reading = null; // { id, index, startedAt, durationMs, total }: the sentence being spoken now
let readCount = 0;
let pageRequest = null;

function readingState() {
  const finished = reading && reading.index === reading.total - 1 && Date.now() > reading.startedAt + reading.durationMs + 800;
  if (finished) reading = null;
  return reading ? { ...reading } : null;
}
function readAloud(sentences) {
  stopSpeech();
  emit({ type: 'quiet' });
  if (!piper) piper = startPiper();
  if (!piper) return null;
  const id = ++readCount;
  let last = -1;
  sentences.forEach((sentence, i) => {
    const text = String(sentence || '').replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(text)) return; // Piper makes no sound for it, so it must not be counted
    speechQueue.push({ text, tag: { id, i } });
    piper.stdin.write(text + '\n');
    last = i;
  });
  if (last < 0) return null;
  reading = { id, index: -1, startedAt: 0, durationMs: 0, total: last + 1 };
  return id;
}
function startBridge() {
  const server = http.createServer((req, res) => {
    const reply = (code, data) => { if (!res.writableEnded) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); } };
    // Web pages cannot send this header to another site, so only the extension and local tools get in.
    if (req.headers['x-jarvis'] !== '1') return reply(403, { ok: false, error: 'forbidden' });
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 4e6) req.destroy(); });
    req.on('end', () => {
      let data = {};
      try { if (body) data = JSON.parse(body); } catch { return reply(400, { ok: false, error: 'bad request' }); }
      const route = req.method + ' ' + req.url.split('?')[0];
      if (route === 'GET /poll') {
        const want = pageRequest && !pageRequest.taken ? { from: pageRequest.from } : null;
        if (want) pageRequest.taken = true;
        return reply(200, { ok: true, reading: readingState(), want });
      }
      if (route === 'POST /read') {
        const sentences = Array.isArray(data.sentences) ? data.sentences.slice(0, 2000) : [];
        const id = sentences.length ? readAloud(sentences) : null;
        const result = id
          ? { ok: true, id, sentences: sentences.length, title: String(data.title || '') }
          : { ok: false, error: sentences.length ? 'The voice engine is not available.' : 'The page had no text to read.' };
        if (pageRequest) { const asked = pageRequest; pageRequest = null; asked.done(result); }
        return reply(id ? 200 : 503, result);
      }
      if (route === 'POST /stop') {
        stopSpeech();
        emit({ type: 'quiet' });
        return reply(200, { ok: true });
      }
      if (route === 'POST /page') {
        if (pageRequest) pageRequest.done({ ok: false, error: 'Replaced by a newer request.' });
        const timer = setTimeout(() => {
          pageRequest = null;
          reply(504, { ok: false, error: 'No browser tab answered. The Jarvis Reader extension must be loaded in the browser, and the page must be open in a visible tab (reload the tab if the extension was just added).' });
        }, 7000);
        pageRequest = { from: data.from === 'top' ? 'top' : 'visible', taken: false, done: (result) => { clearTimeout(timer); reply(result.ok ? 200 : 503, result); } };
        return;
      }
      reply(404, { ok: false, error: 'not found' });
    });
  });
  server.on('error', (err) => console.error('bridge:', err.message));
  server.listen(BRIDGE_PORT, '127.0.0.1');
}
// The extension is loaded into the browser from a folder that stays put across updates of Jarvis.
function installExtension() {
  const from = app.isPackaged ? path.join(process.resourcesPath, 'browser-extension') : path.join(__dirname, '..', 'extension');
  try { fs.cpSync(from, path.join(userDir(), 'browser-extension'), { recursive: true }); } catch {}
}

// ---------- updates: install a newer build from the release folder over this one ----------
function newer(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
function checkForUpdate() {
  if (!app.isPackaged || busy || recorder.active || lesson) return;
  try {
    const dir = pkg.jarvis.releaseDir;
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
    const installer = path.join(dir, path.basename(info.installer));
    if (!newer(info.version, app.getVersion()) || !fs.existsSync(installer)) return;
    spawn(installer, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
  } catch {}
}

// ---------- tray ----------
function buildTray() {
  if (!tray) {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'ui', 'icon.png')).resize({ width: 16, height: 16 }));
    tray.setToolTip('Jarvis');
    tray.on('click', () => applyState(state === 'panel' ? 'orb' : 'panel', true));
  }
  const toggle = (label, key) => ({ label, type: 'checkbox', checked: !!settings[key], click: (item) => setSetting(key, item.checked) });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Jarvis   (Alt+J)', click: () => applyState('panel', true) },
    { type: 'separator' },
    toggle('Watch mode (speaks up on its own)', 'watch'),
    toggle('Show Jarvis my screen when I ask', 'includeScreen'),
    toggle('Speak replies aloud', 'speak'),
    toggle('Wake on the word "Jarvis"', 'wakeWord'),
    toggle('Start with Windows', 'openAtLogin'),
    { type: 'separator' },
    toggle('Pause (no watching, no listening)', 'paused'),
    { label: `Version ${app.getVersion()}`, enabled: false },
    { label: 'Quit Jarvis', click: () => app.quit() },
  ]));
}

// ---------- wiring ----------
ipcMain.on('chat:send', (_e, text) => sendChat(text));
ipcMain.on('chat:stop', () => { if (abortController) abortController.abort(); denyAllPending(); });
ipcMain.on('chat:new', () => { settings.sessionId = null; saveSettings(); });
ipcMain.on('permission:reply', (_e, id, answer) => {
  const pending = pendingPermissions.get(id);
  if (!pending) return;
  pendingPermissions.delete(id);
  if (answer === 'always' && pending.tool !== 'Bash' && pending.tool !== 'PowerShell' && !settings.alwaysAllow.includes(pending.tool)) {
    settings.alwaysAllow.push(pending.tool);
    saveSettings();
  }
  pending.resolve(answer);
});
ipcMain.on('window:state', (_e, next) => {
  if (recorder.active && next === 'panel') { stopTeaching(false); return; } // clicking the orb ends a lesson
  if (SIZES[next]) applyState(next, next === 'panel');
});
ipcMain.on('teach:toggle', () => { if (recorder.active) stopTeaching(false); else startTeaching(); });
ipcMain.on('window:move', (_e, x, y) => {
  const [w, h] = win.getSize();
  win.setPosition(Math.round(x), Math.round(y));
  anchor = { right: Math.round(x) + w, bottom: Math.round(y) + h };
  settings.anchor = anchor;
  saveSettings();
});
ipcMain.on('voice:listen', () => { try { fs.writeFileSync(path.join(voiceDir(), 'listen.flag'), '1'); } catch {} });
ipcMain.on('speech:say', (_e, text) => say(text));
ipcMain.on('speech:stop', () => stopSpeech());
ipcMain.on('speech:reading', (_e, tag, durationMs) => { // a sentence of the page has just started to sound
  if (!reading || !tag || tag.id !== reading.id) return;
  reading = { ...reading, index: tag.i, startedAt: Date.now(), durationMs: Number(durationMs) || 0 };
});
ipcMain.handle('settings:get', () => ({ ...settings, version: app.getVersion() }));
ipcMain.on('settings:set', (_e, key, value) => {
  if (['watch', 'includeScreen', 'speak', 'wakeWord'].includes(key)) setSetting(key, !!value);
});

app.on('second-instance', () => { if (win) applyState('panel', true); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (voiceProc) voiceProc.kill(); if (piper) piper.kill(); hands.stop(); if (recorder.active) recorder.stop(); });

app.whenReady().then(() => {
  fs.mkdirSync(userDir(), { recursive: true });
  loadSettings();
  if (!fs.existsSync(memoryFile())) fs.writeFileSync(memoryFile(), '# What Jarvis remembers\n');
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin });
  createWindow();
  buildTray();
  startVoice();
  installExtension();
  startBridge();
  if (settings.speak && settings.wakeWord) piper = startPiper(); // loaded ahead, so "Yes?" comes at once
  globalShortcut.register('Alt+J', () => applyState(state === 'panel' ? 'orb' : 'panel', true));
  setInterval(watchTick, WATCH_EVERY_MS);
  setTimeout(checkForUpdate, 8000);
  setInterval(checkForUpdate, UPDATE_EVERY_MS);
});
