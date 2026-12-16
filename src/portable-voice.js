// macOS / Linux. Each microphone request is opt-in. Audio stays in memory and
// goes to a local whisper.cpp process over stdin, never to a speech service.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { localEngine } = require('./platform');
const RATE = 16000;

function isWake(text) {
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return /^(?:(?:hey|hei) )?(?:rai|rye|ree|ry|rei|re) ?k(?:uu?|oo)$/.test(words) || words === 'hey jarvis';
}

function wav(frames) {
  const samples = frames.reduce((n, f) => n + f.length, 0);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF');
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  let i = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      out.writeInt16LE(Math.round(Math.min(1, Math.max(-1, sample)) * 32767), i);
      i += 2;
    }
  }
  return out;
}

function localRecognizer(dir, whisperExe) {
  const model = path.join(dir, 'ggml-small.en-q5_1.bin');
  const exe = whisperExe || localEngine(dir, 'whisper-cli');
  if (!exe || !fs.existsSync(model)) throw new Error('Voice input requires whisper-cli and its English model. Run npm run setup.');
  return (audio, signal) => new Promise((resolve, reject) => {
    const args = ['-m', model, '-l', 'en', '-t', '4', '-np', '-nt', '-otxt', '-of', '-', '-f', '-'];
    const child = execFile(exe, args, { signal, timeout: 30000, windowsHide: true }, (err, stdout) => {
      if (err) return reject(new Error('Local speech recognition failed. Check whisper-cli and its English model.'));
      resolve(stdout.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim());
    });
    child.stdin.on('error', () => {}); // execFile reports early exit through its callback
    child.stdin.end(audio);
  });
}

function openMic(receive, fail) {
  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({
    show: false, skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'voice-ui', 'preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
  wc.once('render-process-gone', () => fail(new Error('The microphone worker stopped.')));
  // This IPC receiver belongs only to the local microphone window.
  wc.ipc.on('mic:frame', (_event, frame) => {
    if (frame instanceof Float32Array && frame.length === 1600) receive(frame);
  });
  wc.ipc.once('mic:error', (_event, reason) => fail(new Error(reason)));
  win.loadFile(path.join(__dirname, 'voice-ui', 'index.html')).catch(fail);
  return () => { if (!win.isDestroyed()) win.destroy(); };
}

// The worker sends one 100 ms frame at a time. Keep a short lead-in, then
// stop after a pause in speech. Never accumulate an unbounded recording.
function detector(standby) {
  let frames = [], voiced = 0, silent = 0, elapsed = 0;
  return (frame) => {
    let power = 0;
    for (const sample of frame) power += sample * sample;
    frames.push(frame);
    elapsed++;
    if (power > frame.length * 0.012 ** 2) { voiced++; silent = 0; }
    else if (voiced) silent++;
    else if (frames.length > 2) frames.shift();
    if (voiced && (silent >= (standby ? 5 : 12) || frames.length >= (standby ? 35 : 200))) {
      if (voiced >= 2) return wav(frames);
      frames = []; voiced = silent = 0;
    }
    if (!standby && !voiced && elapsed >= 70) return null; // no words in seven seconds
    return undefined;
  };
}

function startPortableVoice({ onLine, whisperDir, whisperExe, reply = true }, { capture = openMic, recognize } = {}) {
  let wake = false, stopped = false, current = null;

  function cancel() {
    const old = current;
    current = null;
    if (!old) return;
    clearTimeout(old.timer);
    old.controller.abort();
    old.close?.();
  }

  function begin(standby) {
    if (stopped || (standby && !wake)) return;
    cancel();
    const run = current = { controller: new AbortController(), pending: false };
    let collect = detector(standby);
    function fail(error) {
      if (current !== run) return;
      cancel();
      onLine('ERROR:' + error.message);
    }
    async function receive(frame) {
      if (current !== run || run.pending) return;
      clearTimeout(run.timer);
      const audio = collect(frame);
      if (audio === undefined) return;
      run.pending = true;
      if (!standby) { run.close?.(); run.close = null; }
      try {
        const text = audio ? await recognize(audio, run.controller.signal) : '';
        if (current !== run) return; // cancelled while Whisper was running
        if (standby) {
          if (!isWake(text)) { collect = detector(true); run.pending = false; return; }
          onLine('WAKE');
          if (current === run) run.timer = setTimeout(() => begin(false), reply ? 1100 : 0);
        } else {
          cancel();
          onLine(text ? 'TEXT:' + text : 'NONE');
          if (wake && !current) begin(true);
        }
      } catch (err) { fail(err); }
    }
    try {
      recognize ||= localRecognizer(whisperDir, whisperExe);
      run.timer = setTimeout(() => fail(new Error('No microphone signal. Check microphone permissions.')), 15000);
      run.close = capture(receive, fail);
      if (current !== run) run.close?.();
      else if (!standby) onLine('LISTENING');
    } catch (err) { fail(err); }
  }

  return {
    setWake(enabled, speak = reply) {
      reply = speak;
      if (stopped) return;
      if (wake && !enabled) cancel();
      wake = !!enabled;
      if (wake && !current) begin(true);
    },
    listen: () => begin(false),
    pause() { wake = false; cancel(); },
    stop() { stopped = true; wake = false; cancel(); },
  };
}

module.exports = { startPortableVoice, isWake, wav, localRecognizer };
