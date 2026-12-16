// Mouse and keyboard control, through a small PowerShell helper (hands.ps1) that stays running while needed.
const path = require('path');
const { spawn } = require('child_process');

const script = () => path.join(__dirname, 'hands.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const launch = (mode) => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script(), '-Mode', mode], { windowsHide: true });

function lines(stream, onLine) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) onLine(line);
    }
  });
}

let proc = null;
let ready = null;
const waiting = []; // one resolver per command sent, answered in order

function start() {
  if (proc) return ready;
  const mine = (proc = launch('hands'));
  ready = new Promise((resolve, reject) => {
    let up = false;
    lines(mine.stdout, (line) => {
      if (!up) { up = true; return line === 'READY' ? resolve() : reject(new Error(line)); }
      const next = waiting.shift();
      if (next) next(line);
    });
    const gone = () => {
      if (proc === mine) proc = null;
      reject(new Error('The mouse and keyboard helper could not start.'));
      while (waiting.length) waiting.shift()('ERR helper stopped');
    };
    mine.on('error', gone);
    mine.on('exit', gone);
  });
  mine.stdin.on('error', () => {});
  return ready;
}

async function command(text) {
  await start();
  const answer = await new Promise((resolve) => { waiting.push(resolve); proc.stdin.write(text + '\n'); });
  if (!answer.startsWith('OK')) throw new Error(answer.replace(/^ERR\s*/, '') || 'The action failed.');
  return answer.slice(2).trim();
}

const whole = (n) => Math.round(Number(n) || 0);

module.exports = {
  position: async () => { const [x, y] = (await command('pos')).split(' ').map(Number); return { x, y }; },
  move: (x, y) => command(`move ${whole(x)} ${whole(y)}`),
  click: (x, y, kind = 'left') => command(`click ${whole(x)} ${whole(y)} ${['left', 'right', 'double'].includes(kind) ? kind : 'left'}`),
  scroll: (x, y, notches) => command(`scroll ${whole(x)} ${whole(y)} ${whole(notches)}`),
  type: (text) => command('type ' + Buffer.from(String(text), 'utf8').toString('base64')),
  key: (combo) => {
    const clean = String(combo).toLowerCase().replace(/\s+/g, '');
    if (!/^[a-z0-9+]+$/.test(clean)) return Promise.reject(new Error('Keys look like "ctrl+s" or "enter".'));
    return command('key ' + clean);
  },
  stop: () => { if (proc) { const p = proc; proc = null; p.kill(); } },
  /** Reports the user's own mouse presses until the returned function is called. */
  watchClicks(onClick) {
    const watcher = launch('clicks');
    lines(watcher.stdout, (line) => {
      const m = /^(R?CLICK) (-?\d+) (-?\d+)$/.exec(line);
      if (m) onClick({ button: m[1] === 'CLICK' ? 'left' : 'right', x: Number(m[2]), y: Number(m[3]) });
    });
    watcher.on('error', () => {});
    return () => watcher.kill();
  },
};
