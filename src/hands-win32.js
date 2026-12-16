// Mouse and keyboard control, through a small PowerShell helper (hands.ps1) that stays running while needed.
const path = require('path');
const childProcess = require('node:child_process');

const script = () => path.join(__dirname, 'hands.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const launch = (mode) => childProcess.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script(), '-Mode', mode], { windowsHide: true });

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

let current = null;

function start() {
  if (current) return current;
  const mine = launch('hands');
  // Keep replies with their own helper. A stopped process may exit after the next task starts.
  const session = current = { proc: mine, tail: Promise.resolve() };
  session.ready = new Promise((resolve, reject) => {
    let up = false;
    lines(mine.stdout, (line) => {
      if (!up) { up = true; return line === 'READY' ? resolve() : reject(new Error(line)); }
      const next = session.next;
      session.next = null;
      if (next) next(line);
    });
    const gone = () => {
      if (session === current) current = null;
      reject(new Error('The mouse and keyboard helper could not start.'));
      if (session.next) session.next('ERR helper stopped');
      session.next = null;
    };
    mine.on('error', gone);
    mine.on('exit', gone);
  });
  mine.stdin.on('error', () => mine.kill());
  return session;
}

function command(text) {
  const session = start();
  const action = session.tail.then(async () => {
    await session.ready;
    let result = '';
    for (const line of Array.isArray(text) ? text : [text]) {
      if (current !== session) throw new Error('Desktop control stopped.');
      const answer = await new Promise((resolve) => {
        session.next = resolve;
        session.proc.stdin.write(line + '\n');
      });
      if (!answer.startsWith('OK')) throw new Error(answer.replace(/^ERR\s*/, '') || 'The action failed.');
      result = answer.slice(2).trim();
    }
    return result;
  });
  session.tail = action.catch(() => {});
  return action;
}

function stop() {
  if (!current) return;
  const { proc } = current;
  current = null;
  // Finish releasing any pressed keys or mouse buttons before the helper exits.
  proc.stdin.end();
  const timer = setTimeout(() => proc.kill(), 1200);
  timer.unref();
  proc.once('exit', () => clearTimeout(timer));
}

const whole = (n) => Math.round(Number(n) || 0);

module.exports = {
  position: async () => { const [x, y] = (await command('pos')).split(' ').map(Number); return { x, y }; },
  move: (x, y) => command(`move ${whole(x)} ${whole(y)}`),
  click: (x, y, kind = 'left') => command(`click ${whole(x)} ${whole(y)} ${['left', 'right', 'double'].includes(kind) ? kind : 'left'}`),
  scroll: (x, y, notches) => command(`scroll ${whole(x)} ${whole(y)} ${whole(notches)}`),
  // Bound the amount already sent to the helper when Escape is pressed, without splitting surrogate pairs.
  type: (text) => command((String(text).match(/.{1,8}/gsu) || []).map((s) => 'type ' + Buffer.from(s, 'utf8').toString('base64'))),
  key: (combo) => {
    const clean = String(combo).toLowerCase().replace(/\s+/g, '');
    if (!/^[a-z0-9]+(?:\+[a-z0-9]+){0,5}$/.test(clean)) return Promise.reject(new Error('Keys look like "ctrl+s" or "enter".'));
    return command('key ' + clean);
  },
  stop,
  /** Reports the user's own mouse presses until the returned function is called. */
  watchClicks(onClick) {
    const watcher = launch('clicks');
    let active = true;
    lines(watcher.stdout, (line) => {
      const m = /^(R?CLICK) (-?\d+) (-?\d+)$/.exec(line);
      if (active && m) onClick({ button: m[1] === 'CLICK' ? 'left' : 'right', x: Number(m[2]), y: Number(m[3]) });
    });
    watcher.on('error', () => {});
    return () => { active = false; watcher.kill(); };
  },
};
