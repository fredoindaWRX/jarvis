const { app, BrowserWindow, ipcMain, Tray, Menu, globalShortcut, screen, desktopCapturer, powerMonitor, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, execFile } = require('child_process');
const agent = require('./agent');
const fallback = require('./local4b');
const { skipsContextImage } = require('./localAgent');
const hands = require('./hands');
const tools = require('./tools');
const teach = require('./teach');
const { dialog } = require('electron');
const { isWindows, osLabel, localEngine, displayMapping, asDip } = require('./platform');
const profile = require('./profile');
const updates = require('./updates');
const canAutostart = isWindows || process.platform === 'darwin';

if (!app.requestSingleInstanceLock()) { app.quit(); return; }

const SIZES = { orb: [96, 96], toast: [400, 132], panel: [420, 620] };
const WATCH_EVERY_MS = 60_000;
const UPDATE_EVERY_MS = 30 * 60_000;

let win, tray, trayMenu, voiceProc;
let state = 'orb';
let anchor = null; // bottom-right corner of the window, kept fixed across sizes
let busy = false;
let abortController = null;
let lastGlance = null;
let signInWarned = false;
const recentSuggestions = [];
const pendingPermissions = new Map();
let permissionSeq = 0;
let handsActive = false;   // Raiku has been allowed to work the mouse and keyboard for the task in hand
let turnDisplayId = null;  // the screen he is working on during this reply
let teachAfterTurn = false;

let watchController;
let portableVoice;
let voiceGeneration = 0;
let listening = false;
function applyLoginSetting() {
  if (!app.isPackaged || !canAutostart) return;
  try {
    if (isWindows) app.setLoginItemSettings({ openAtLogin: false, name: 'electron.app.Jarvis' });
    app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin });
  } catch (err) { console.warn('Login setting:', err.message); }
}

// ---------- settings ----------
const userDir = () => app.getPath('userData');
const settingsFile = () => path.join(userDir(), 'settings.json');
const memoryFile = () => path.join(userDir(), 'memory.md');
const voiceDir = () => path.join(userDir(), 'voice');
const localHistory = [];
let moveSaveTimer = null;
let settings = { preferLocal:false, enableFallback: true, watch: false, includeScreen: true, speak: true, wakeWord: isWindows, openAtLogin: isWindows, paused: false, sessionId: null, anchor: null, alwaysAllow: [] };

function loadSettings() {
  if (fs.existsSync(settingsFile())) settings = profile.parseSettings(settings, JSON.parse(fs.readFileSync(settingsFile(), 'utf8')));
}
function saveSettings() {
  // A preference change or shutdown also persists any pending window position.
  if (moveSaveTimer !== null) {
    clearTimeout(moveSaveTimer);
    moveSaveTimer = null;
  }
  try { profile.save(settingsFile(), settings); } catch (err) { emit({type: 'error', message: 'Could not save settings. ' + err.message}); }
}
function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  if (key === 'openAtLogin') applyLoginSetting();
  if (key==='preferLocal'||key==='enableFallback'||(key === 'watch' && !value) || settings.paused) watchController?.abort();
  if (busy && (key==='preferLocal'||(key==='includeScreen'&&!value)|| (key==='enableFallback'&&!value))) stopNow();
  if (key === 'paused' && value) {
    stopNow();
    clearTimeout(teachTimer);
    clearTimeout(lessonTimer);
    lesson = null;
    recorder.cancel();
    emit({type: 'teach', on:false});
    stopSpeech();
    emit({type:'quiet'});
  }
  if (key === 'wakeWord' || key === 'paused') {
    stopVoice();
    if (!settings.paused) startVoice();
  } else if (key === 'speak') syncWakeFlag();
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
  if (process.platform !== 'linux') win.setContentProtection(true); // Windows leaves Raiku out of screen captures, so he never has to hide for one
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable && !params.selectionText) trayMenu?.popup({ window: win });
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => applyState('orb'));
}

// ---------- screen ----------
// A picture of one screen (the one the pointer is on, unless a display is named), with the way to turn a point
// of the picture into a point of the real screen and back.
async function captureView(displayId) {
  const displays = screen.getAllDisplays();
  const display = displays.find((d) => d.id === displayId) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const pxW = display.size.width * display.scaleFactor;
  const pxH = display.size.height * display.scaleFactor;
  const scale = Math.min(1, 1600 / pxW);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(pxW * scale), height: Math.round(pxH * scale) } });
  const src = sources.find((s) => s.display_id === String(display.id)) || (displays.length === 1 ? sources[0] : null);
  if (!src || src.thumbnail.isEmpty()) return null;
  return {image: src.thumbnail, display, ...displayMapping(screen, display, src.thumbnail)};
}
async function captureScreen(id) {
  const view = await captureView(id);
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
function askPermission(tool, summary, target) {
  return new Promise((resolve) => {
    const id = ++permissionSeq;
    pendingPermissions.set(id, { resolve, tool, target });
    win.setIgnoreMouseEvents(false); // the card has to be clickable, even in the middle of a task
    if (state !== 'panel') applyState('panel', true);
    emit({ type: 'permission', id, tool, summary, target, canAlways: !tool.startsWith('local:') && tool !== 'Bash' && tool !== 'PowerShell' });
  }).then((answer) => {
    if (abortController?.signal.aborted) return 'deny';
    if(tool.startsWith('local:') && (answer!=='allow'||settings.paused||!abortController))return 'deny';
    const hands=tool==='hands'||/^local:(click|type_text|press_key|scroll)$/.test(tool);
    if (hands && (answer === 'task' || answer === 'allow')) {
      if (!beginHands()) return 'deny';
    }
    else if (handsActive) tuckAway();
    return answer;
  });
}

// ---------- working the mouse and keyboard ----------
function stopNow() {
  teachAfterTurn = false;
  hands.stop();
  if (abortController) abortController.abort();
  denyAllPending();
}
function tuckAway() {
  applyState('orb');
  win.blur();                      // the approval click gave Raiku the keyboard; give it back
  win.setIgnoreMouseEvents(true);  // his own clicks must fall through the orb
}
function beginHands() {
  if (!handsActive && !globalShortcut.register('Escape', stopNow)) {
    emit({type:'error', message:'Cannot register Esc to stop mouse control. Close any conflicting shortcut and try again.'});
    return false;
  }
  handsActive = true;
  tuckAway();
  return true;
}
function endHands() {
  hands.stop();
  if (!handsActive) return;
  handsActive = false;
  globalShortcut.unregister('Escape');
  win.setIgnoreMouseEvents(false);
  applyState('panel');
}
function ensureActive() {
  if (!busy || !abortController || abortController.signal.aborted) throw new Error('This task has stopped.');
}
const toolDefs = tools.build({
  signal: () => abortController?.signal,
  ensureActive,
  look: async (screenNumber) => {
    ensureActive();
    if (settings.paused) throw new Error('Screen access is paused.');
    const displays = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x);
    const asked = displays[Math.round(Number(screenNumber)) - 1];
    if (screenNumber != null && !asked) throw new Error('That display is unavailable.');
    const view = await captureView(asked ? asked.id : turnDisplayId);
    ensureActive();
    if (!view) return null;
    turnDisplayId = view.display.id;
    const size = view.image.getSize();
    return { jpeg: view.image.toJPEG(75), width: size.width, height: size.height, toScreen: view.toScreen,
      screen: displays.findIndex((d) => d.id === view.display.id) + 1, screens: displays.length };
  },
  note: (text) => emit({ type: 'note', text }),
  teachAfterThisReply: () => { teachAfterTurn = true; },
  // Esc is the user's stop key while Raiku works; when he needs to press it himself it is handed back for a moment.
  pressingEscape: async (isEscape, press) => {
    const lend = isEscape && handsActive;
    if (lend) globalShortcut.unregister('Escape');
    try { await press(); } finally { if (lend && handsActive && !globalShortcut.register('Escape', stopNow)) stopNow(); }
  },
});

// ---------- being shown a task ----------
const learned = () => teach.skills(path.join(userDir(), 'skills'));
const recorder = teach.recorder({
  captureView: () => captureView(),
  isOwnWindow: (sx, sy) => {
    const p = asDip(screen, sx, sy);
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
  if (settings.paused || recorder.active || lesson || busy) return;
  watchController?.abort();
  stopSpeech();
  emit({ type: 'quiet' });
  applyState('orb');
  recorder.start();
  emit({ type: 'teach', on: true });
  if (settings.speak) say("Go ahead, I'm watching. Say Raiku, or click me, when you're done.");
  teachTimer = setTimeout(() => stopTeaching(false), 5 * 60_000);
}
// Ends the watching. With waitForWords, what the user says next (they have just said "Raiku") goes along as a remark.
async function stopTeaching(waitForWords) {
  if (!recorder.active || lesson) return;
  clearTimeout(teachTimer);
  const pending = lesson = { frames: null };
  pending.frames = await recorder.stop();
  if (lesson !== pending || settings.paused) return;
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
    abortController = new AbortController();
    const skill = await agent.learn({ preferLocal:settings.preferLocal, enableFallback:settings.enableFallback,memoryFile:memoryFile(), frames, note: remark, existing: learned().list(), abortController });
    if (abortController.signal.aborted || settings.paused) return;
    if (!skill) emit({ type: 'text', text: "I watched, but I couldn't make out a task I could repeat. Show me again, a little slower?" });
    else {
      learned().save(skill.name, skill.title, skill.body);
      emit({ type: 'text', text: `Got it. I've learned "${skill.title}". Ask me to do it whenever you like, and correct me if I have a step wrong.` });
      emit({ type: 'detail', text: skill.body });
    }
  } catch (err) {
    if (!abortController?.signal.aborted) emit({ type: 'error', message: String(err && err.message ? err.message : err) });
  } finally {
    abortController = null;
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
  watchController?.abort();
  busy = true;
  emit({ type: 'user', text });
  emit({ type: 'busy', busy: true });
  abortController = new AbortController();
  try {
    turnDisplayId=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id ?? null;
    // Skip unused context for exact local checks or a fresh approved capture.
    const attachScreen = settings.includeScreen && !settings.paused && !(settings.preferLocal && skipsContextImage(text));
    const shot = attachScreen ? await captureScreen(turnDisplayId).catch(() => null) : null;
    ensureActive();
    const imageJpeg = shot && !shot.isEmpty() ? shot.toJPEG(72) : null;
    const run = (sessionId) => agent.chat({
      preferLocal:settings.preferLocal, paused:settings.paused, localHistory,
      text, imageJpeg, sessionId, enableFallback: settings.enableFallback, memoryFile: memoryFile(), alwaysAllow: settings.alwaysAllow, askPermission, abortController,
      toolDefs, learned: { dir: learned().dir, list: learned().list() },
      emit: (ev) => {
        if (ev.type === 'session') { settings.sessionId = ev.sessionId; saveSettings(); } else emit(ev);
      },
    });
    try {
      await run(settings.sessionId);
    } catch (err) {
      if (abortController.signal.aborted) throw err;
      if (err.noReplay || !settings.sessionId || !/no conversation found|session (?:not found|does not exist)|cannot resume/i.test(err.message)) throw err;
      settings.sessionId = null; // the old conversation could not be resumed; start a fresh one
      await run(null);
    }
  } catch (err) {
    if (!abortController.signal.aborted) emit({ type: 'error', message: String(err && err.message ? err.message : err) });
  } finally {
    denyAllPending();
    endHands();
    abortController = null;
    turnDisplayId = null;
    busy = false;
    emit({ type: 'busy', busy: false });
    if (teachAfterTurn) { teachAfterTurn = false; startTeaching(); }
  }
}

// ---------- watch mode ----------
async function watchTick() {
  if (watchController || !settings.watch || settings.paused || busy || recorder.active || lesson || settingUp || listening) return;
  if (powerMonitor.getSystemIdleTime() > 120) return; // nobody at the keyboard
  watchController = new AbortController();
  let analyzed = null;
  try {
    const shot = await captureScreen();
    if (watchController.signal.aborted || busy || recorder.active) return;
    if (!shot || shot.isEmpty()) return;
    const print = fingerprint(shot);
    if (difference(print, lastGlance) < 3) return; // screen looks the same as last time
    analyzed = print;
    const suggestion = await agent.glance({ preferLocal:settings.preferLocal,enableFallback:settings.enableFallback,imageJpeg: shot.toJPEG(70), memoryFile: memoryFile(), recent: recentSuggestions, abortController: watchController });
    if (watchController.signal.aborted || busy || recorder.active || !settings.watch || settings.paused) return;
    signInWarned = false;
    if (!suggestion) return;
    recentSuggestions.push(suggestion);
    if (recentSuggestions.length > 6) recentSuggestions.shift();
    if (state === 'orb') applyState('toast');
    emit({ type: 'suggestion', text: suggestion });
  } catch (err) {
    if (watchController.signal.aborted) return;
    // A failed glance is never shown as a suggestion; sign-in trouble is reported once.
    if (err && err.signIn && !signInWarned) {
      signInWarned = true;
      emit({ type: 'error', message: 'Watch mode is waiting: Raiku is not signed in to Claude. Open a terminal, run "claude auth login", sign in, and it will carry on by itself.' });
    }
    console.error('watch:', err);
  } finally {
    // Retry interrupted work next time, but avoid retrying a failed service
    // every minute while the screen stays the same.
    if (analyzed && !watchController.signal.aborted) lastGlance = analyzed;
    watchController = null;
  }
}

// ---------- voice ----------
function syncWakeFlag() {
  if (!isWindows) {
    portableVoice?.setWake(settings.wakeWord && !settings.paused, settings.speak);
    return;
  }
  const file = path.join(voiceDir(), 'wake.on');
  try {
    if (settings.wakeWord && !settings.paused) fs.writeFileSync(file, '1'); else fs.rmSync(file, { force: true });
  } catch {}
  // reply.on: Raiku answers the wake word aloud, so the listener waits for him to finish before it listens.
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
    const exe = localEngine(whisperDir(), 'whisper-cli');
    const model = path.join(whisperDir(), 'ggml-small.en-q5_1.bin');
    if (!exe || !fs.existsSync(model)) return resolve(fallback);
    const threads = String(Math.max(2, Math.min(8, os.cpus().length)));
    const args = ['-m', model, '-f', wavFile, '-l', 'en', '-t', threads, '-nt', '-np', '--prompt', 'Raiku.'];
    execFile(exe, args, { cwd: whisperDir(), windowsHide: true, timeout: 30000 }, (err, stdout) => {
      if (err) return resolve(fallback);
      // Whisper marks silence and noises in brackets, such as [BLANK_AUDIO] or (keyboard clicking).
      resolve(String(stdout).replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim());
    });
  });
}
function stopVoice() {
  ++voiceGeneration;
  listening = false;
  portableVoice?.stop();
  portableVoice = null;
  if (voiceProc) { voiceProc.kill(); voiceProc = null; }
  emit({type: 'voice', status: 'idle'});
}
function startVoice(manual = false) {
  if (settings.paused) return;
  const generation = ++voiceGeneration;
  const valid = () => generation === voiceGeneration && !settings.paused;
  const status = (state, message) => {
    listening = state === 'listening' || state === 'transcribing';
    if (listening) watchController?.abort();
    emit({type: 'voice', status: state, message});
  };
  function onLine(line) {
    if (!valid()) return;
    if (line === 'WAKE' && settings.wakeWord) {
      if (recorder.active) stopTeaching(true);
      applyState('panel', true);
      stopSpeech();
      emit({type: 'quiet'});
      if (settings.speak) say('Yes?');
    } else if (line === 'LISTENING') status('listening');
    else if (line === 'NONE') {
      status('idle');
      if (lesson?.frames) learnLesson('');
      finishVoice();
    } else if (line.startsWith('TEXT:')) {
      status('idle');
      sendChat(line.slice(5));
      finishVoice();
    } else if (line.startsWith('HEARD:')) {
      status('transcribing');
      const wav = path.join(voiceDir(), 'heard.wav');
      transcribe(wav, line.slice(6)).then(words => {
        if (!valid()) return;
        fs.rm(wav, {force:true}, () => {});
        status('idle');
        sendChat(words);
        finishVoice();
      });
    } else if (line.startsWith('ERROR:')) status('error', line.slice(6));
  }
  function finishVoice() {
    if (isWindows && !settings.wakeWord && valid()) stopVoice();
  }
  if (!isWindows) {
    portableVoice = require('./portable-voice').startPortableVoice({onLine, whisperDir: whisperDir(), reply: settings.speak});
    syncWakeFlag();
    return;
  }
  fs.mkdirSync(voiceDir(), {recursive: true});
  fs.rmSync(path.join(voiceDir(), 'listen.flag'), {force:true});
  syncWakeFlag();
  if (!manual && !settings.wakeWord) return;
  const script = path.join(__dirname, 'voice.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  const child = voiceProc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-FlagDir', voiceDir()], {windowsHide: true});
  require('node:readline').createInterface({input: child.stdout}).on('line', line => onLine(line.trim()));
  child.stderr.resume();
  child.on('error', err => onLine('ERROR:' + err.message));
  child.once('close', () => {
    if (voiceProc === child) {
      voiceProc = null;
      if (listening) status('error','Microphone helper stopped. Press the mic to retry.');
    }
  });
}
function listen() {
  if (settings.paused || listening || busy) return;
  if (!isWindows) return portableVoice?.listen();
  if (!voiceProc) startVoice(true);
  try { fs.writeFileSync(path.join(voiceDir(), 'listen.flag'), '1'); }
  catch (err) { emit({type:'voice', status:'error', message:err.message}); }
}

// ---------- speech: a natural voice made on this PC by Piper; the Windows voice is the fallback ----------
const PIPER_VOICE = 'en_GB-alan-medium.onnx';
const piperDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'piper') : path.join(__dirname, '..', 'vendor', 'piper'));
const speechDir = () => path.join(userDir(), 'speech');
let piper = null; // stays running so the voice is loaded once, not per sentence
let speechQueue = []; // sentences given to Piper that have not come back as sound yet

function startPiper() {
  const exe = localEngine(piperDir(), 'piper');
  const model = path.join(piperDir(), PIPER_VOICE);
  if (!exe || !fs.existsSync(model)) return null;
  fs.rmSync(speechDir(), { recursive: true, force: true });
  fs.mkdirSync(speechDir(), { recursive: true });
  const proc = spawn(exe, ['--model', model, '--output_dir', speechDir()], { cwd: piperDir(), windowsHide: true });
  const failed = () => {
    if (piper !== proc) return; // stopped on purpose
    piper = null;
    const unsaid = speechQueue.filter((s) => !s.tag).map((s) => s.text).join(' ');
    speechQueue = [];
    reading = null;
    if (unsaid) emit({ type: 'say', text: spoken(unsaid) });
  };
  let buffer = '';
  proc.stdout.on('data', (chunk) => { // one line per finished sentence: the path of its sound file
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const name = buffer.slice(0, nl).trim();
      const file = path.resolve(speechDir(), name);
      buffer = buffer.slice(nl + 1);
      if (piper !== proc || path.dirname(file) !== speechDir() || !/\.wav$/i.test(file)) continue;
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
const spoken = (text) => text.replace(/\bRaiku\b/gi, 'Rye-koo');
function say(text) {
  const sentences = String(text || '').split(/\n+|(?<=[.!?:])\s+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
  if (!sentences.length || readingState()) return; // while he reads a page aloud, his own replies stay on screen only
  if (!piper) piper = startPiper();
  if (!piper) { emit({ type: 'say', text: spoken(sentences.join(' ')) }); return; }
  for (const sentence of sentences) {
    speechQueue.push({ text: sentence, tag: null });
    piper.stdin.write(spoken(sentence) + '\n');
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
// The Raiku Reader browser extension talks to this small server, which only this PC can reach.
// It sends the sentences of the open page; Raiku speaks them and reports which one is sounding now,
// and the extension highlights it and scrolls along.
//   GET  /poll  -> { reading, want }   asked a few times a second by the visible browser tab
//   POST /read  { sentences: [..] }    the tab hands over its text; reading starts
//   POST /stop                         stop reading
//   POST /page  { from: 'visible' | 'top' }   Raiku himself asks the open tab to start (waits for the answer)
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
    piper.stdin.write(spoken(text) + '\n');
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
          reply(504, { ok: false, error: 'No browser tab answered. The Raiku Reader extension must be loaded in the browser, and the page must be open in a visible tab (reload the tab if the extension was just added).' });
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
// The extension is loaded into the browser from a folder that stays put across updates of Raiku.
function installExtension() {
  const from = app.isPackaged ? path.join(process.resourcesPath, 'browser-extension') : path.join(__dirname, '..', 'extension');
  try { fs.cpSync(from, path.join(userDir(), 'browser-extension'), { recursive: true }); } catch {}
}

// Local release feed. The hash checks file integrity. The user chooses whether to trust the publisher.
let updating = false;
let postponed = '';
const updateBusy = () => busy || settingUp || recorder.active || lesson || listening || readingState();
async function checkForUpdate(manual = false) {
  if (!isWindows || !app.isPackaged || updating) return;
  if (updateBusy()) {
    if (manual) dialog.showMessageBox({message:'Finish the current task, then check again.'});
    return;
  }
  updating = true;
  try {
    const locations = [path.join(userDir(), 'updates'), path.join(app.getPath('desktop'), 'INVENTIONS', 'Jarvis', 'release')];
    const releases = await Promise.all(locations.map(dir => updates.candidate(dir, app.getVersion())));
    const item = releases.filter(Boolean).sort((a,b) => updates.newer(a.version,b.version) ? -1 : 1)[0];
    if (!item) {
      if (manual) await dialog.showMessageBox({message:'No newer local Raiku release found.',detail:'Update folders\n' + locations.join('\n')});
      return;
    }
    if (updateBusy() || (!manual && postponed === item.version)) return;
    const answer = await dialog.showMessageBox({type:'question',message:'Install Raiku ' + item.version + '?',
      detail:'Only proceed if you trust this local installer. Raiku will restart.\n' + item.file, buttons:['Install and restart','Later'], defaultId:1, cancelId:1});
    if (answer.response !== 0) { postponed = item.version; return; }
    if (await updates.checksum(item.file) !== item.sha256) throw new Error('The installer changed. Check the release folder.');
    if (updateBusy()) return;
    await new Promise((resolve, reject) => {
      const child = spawn(item.file, ['/S','--force-run'], {detached:true, stdio:'ignore', windowsHide:true});
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
    app.quit();
  } catch (err) {
    if (manual) dialog.showErrorBox('Raiku update failed', err.message);
    else console.error('Update:', err.message);
  } finally { updating = false; }
}

// A user-initiated, cancellable install. No model downloads on chat or startup.
let settingUp = null;
let setupLabel = '';
async function setupFallback() {
  if (settingUp) { settingUp.abort(); return; }
  const native = fallback.findRuntime();
  const hasText = native && fs.existsSync(fallback.modelFile(userDir()));
  const existing = hasText && fs.existsSync(fallback.visionFile(userDir()));
  const description = existing ? 'Verify both Qwen files and test the local model.' :
    native ? 'Download '+(hasText?'the 672 MB vision adapter':'the 2.74 GB model and 672 MB vision adapter')+' from Hugging Face and verify each SHA-256. Install llama-completion and llama-mtmd-cli together.' :
      'Request qwen3.5:4b from Ollama on this computer (about 4 GB), then test it. Start Ollama before continuing.';
  const {response} = await dialog.showMessageBox({type:'question',message:'Set up local Qwen3.5 4B?',detail:description +
    '\n\nQwen uses the screen when enabled. Each proposed tool action asks for permission. Cancel setup from the menu.',
    buttons:[existing?'Test model':'Set up','Cancel'],cancelId:1,defaultId:0});
  if (response !== 0 || settingUp) return;
  watchController?.abort();
  const controller = settingUp = new AbortController();
  const progress = label => { setupLabel=label; buildTray(); };
  try {
    progress('Preparing local 4B');
    await fallback.setup({dir:userDir(), signal:controller.signal, progress,vision:true});
    progress('Testing Qwen3.5 4B');
    const test = await fallback.structured({dir:userDir(),signal:controller.signal,
      system:'Answer with JSON only. The only field is answer.',text:'What is 3 plus 4? Put the digit alone in the answer field.',
      format:{type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false},
      images:[fs.readFileSync(path.join(__dirname,'ui','icon.png'))]});
    if(String(test?.answer).trim()!=='7')throw Error('The test reply was incorrect. Check the local model and try again.');
    controller.signal.throwIfAborted();
    setSetting('enableFallback',true);
    await dialog.showMessageBox({message:'Local Qwen3.5 4B is ready.',detail:'Select Local for direct Qwen chat, or leave it off for automatic fallback. Right-click the bolt to manage settings.'});
  } catch(err) {
    if (!controller.signal.aborted) dialog.showErrorBox('Local 4B setup failed',err.message);
  } finally {
    settingUp=null;
    setupLabel='';
    if (!quitting) buildTray();
  }
}
let quitting = false;

// ---------- tray ----------
function buildTray() {
  if (!tray) {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'ui', 'icon.png')).resize({ width: 16, height: 16 }));
    tray.setToolTip('Raiku');
    tray.on('click', () => applyState(state === 'panel' ? 'orb' : 'panel', true));
  }
  const toggle = (label, key) => ({ label, type: 'checkbox', checked: !!settings[key], click: (item) => setSetting(key, item.checked) });
  trayMenu = Menu.buildFromTemplate([
    { label: 'Open Raiku   (Alt+J)', click: () => applyState('panel', true) },
    { type: 'separator' },
    toggle('Local mode (skip Claude)', 'preferLocal'),
    toggle('Use local 4B if Claude is unavailable', 'enableFallback'),
    {label:settingUp ? 'Cancel · ' + setupLabel : 'Set up local 4B', click:setupFallback},
    {type:'separator'},
    toggle('Watch mode (speaks up on its own)', 'watch'),
    toggle('Show Raiku my screen when I ask', 'includeScreen'),
    toggle('Speak replies aloud', 'speak'),
    toggle('Wake on the word "Raiku"', 'wakeWord'),
    ...(canAutostart && app.isPackaged ? [toggle('Start with ' + osLabel, 'openAtLogin')] : []),
    ...(isWindows && app.isPackaged ? [{label:'Check for local updates',click:() => checkForUpdate(true)}] : []),
    { type: 'separator' },
    toggle('Pause (no watching, no listening)', 'paused'),
    { label: `Version ${app.getVersion()}`, enabled: false },
    { label: 'Quit Raiku', click: () => app.quit() },
  ]);
  tray.setContextMenu(trayMenu);
}

// ---------- wiring ----------
ipcMain.on('chat:send', (_e, text) => sendChat(text));
ipcMain.on('chat:stop', stopNow);
ipcMain.on('chat:new', () => { localHistory.length=0; settings.sessionId = null; saveSettings(); });
ipcMain.on('permission:reply', (_e, id, answer, point) => {
  const pending = pendingPermissions.get(id);
  if (!pending) return;
  pendingPermissions.delete(id);
  const valid = pending.tool.startsWith('local:') ? ['allow','deny'] : pending.tool === 'hands' ? ['task','allow','deny'] : ['allow','deny', ...(['PowerShell','Bash'].includes(pending.tool) ? [] : ['always'])];
  if (!valid.includes(answer)) answer = 'deny';
  if(point!=null && answer==='allow'){
    const t=pending.target;
    if(!t||!['local:click','local:scroll'].includes(pending.tool)||!Number.isInteger(point.x)||!Number.isInteger(point.y)||
       point.x<0||point.y<0||point.x>=t.width||point.y>=t.height)answer='deny';
    else {t.x=point.x;t.y=point.y;}
  }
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
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const [w, h] = win.getSize();
  win.setPosition(Math.round(x), Math.round(y));
  anchor = { right: Math.round(x) + w, bottom: Math.round(y) + h };
  settings.anchor = anchor;
  // Keep dragging responsive without a synchronous write and rename per frame.
  if (moveSaveTimer !== null) clearTimeout(moveSaveTimer);
  moveSaveTimer = setTimeout(saveSettings, 200);
});
ipcMain.on('voice:listen', listen);
ipcMain.on('speech:say', (_e, text) => say(text));
ipcMain.on('speech:stop', () => stopSpeech());
ipcMain.on('speech:reading', (_e, tag, durationMs) => { // a sentence of the page has just started to sound
  if (!reading || !tag || tag.id !== reading.id) return;
  reading = { ...reading, index: tag.i, startedAt: Date.now(), durationMs: Number(durationMs) || 0 };
});
ipcMain.handle('settings:get', () => ({ ...settings, version: app.getVersion() }));
ipcMain.on('settings:set', (_e, key, value) => {
  if (['watch', 'includeScreen', 'speak', 'wakeWord', 'preferLocal'].includes(key)) setSetting(key, !!value);
});

app.on('second-instance', () => { if (win) applyState('panel', true); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  quitting=true;
  if (moveSaveTimer !== null) saveSettings();
  settingUp?.abort();
  globalShortcut.unregisterAll();
  stopVoice();
  stopNow();
  watchController?.abort();
  if (piper) piper.kill();
  recorder.cancel();
});

app.whenReady().then(() => {
  fs.mkdirSync(userDir(), { recursive: true });
  profile.migrate(path.join(app.getPath('appData'), 'Jarvis'), userDir());
  loadSettings();
  if (!fs.existsSync(memoryFile())) fs.writeFileSync(memoryFile(), '# What Raiku remembers\n');
  applyLoginSetting();
  createWindow();
  buildTray();
  win.webContents.once('did-finish-load', () => startVoice());
  installExtension();
  startBridge();
  if (settings.speak && settings.wakeWord) piper = startPiper(); // loaded ahead, so "Yes?" comes at once
  globalShortcut.register('Alt+J', () => applyState(state === 'panel' ? 'orb' : 'panel', true));
  setInterval(watchTick, WATCH_EVERY_MS);
  if (isWindows && app.isPackaged) {
    setTimeout(checkForUpdate, 8000);
    setInterval(checkForUpdate, UPDATE_EVERY_MS);
  }
}).catch(err => {
  dialog.showErrorBox('Raiku could not start', err.message);
  app.quit();
});
