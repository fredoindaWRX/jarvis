// Being shown a task: while the user works, keep a picture of the screen at every mouse press and whenever the
// screen changes (typing, pages loading). Keystrokes themselves are never recorded; what was typed is read off the pictures.
// Also keeps the tasks learned this way, one Markdown file each.
const fs = require('fs');
const path = require('path');
const hands = require('./hands');

const MAX_KEPT = 90;   // pictures held while recording
const MAX_SHOWN = 30;  // pictures handed over to be learned from
const WIDTH = 1200;

/** ctx: { captureView() -> { image, toImage(screenX, screenY) } | null, isOwnWindow(screenX, screenY), fingerprint(image), difference(a, b) } */
function recorder(ctx) {
  let rec = null;

  function grab(click) {
    const mine = rec;
    mine.chain = mine.chain.then(async () => {
      if (rec !== mine) return;
      const view = await ctx.captureView().catch(() => null);
      if (!view || rec !== mine) return;
      const print = ctx.fingerprint(view.image);
      if (!click && ctx.difference(print, mine.lastPrint) < 1.5) return; // nothing new to see
      mine.lastPrint = print;
      const size = view.image.getSize();
      const k = Math.min(1, WIDTH / size.width);
      const image = k < 1 ? view.image.resize({ width: WIDTH, quality: 'good' }) : view.image;
      const frame = { t: (Date.now() - mine.t0) / 1000, jpeg: image.toJPEG(60) };
      if (click) {
        const p = view.toImage(click.x, click.y);
        frame.click = { x: Math.round(p.x * k), y: Math.round(p.y * k), button: click.button };
      }
      mine.frames.push(frame);
      if (mine.frames.length > MAX_KEPT) { // make room by dropping the oldest picture that is not a mouse press
        const i = mine.frames.findIndex((f) => !f.click);
        mine.frames.splice(i < 0 ? 0 : i, 1);
      }
    });
    return mine.chain;
  }

  return {
    get active() { return !!rec; },
    start() {
      if (rec) return;
      rec = { t0: Date.now(), frames: [], lastPrint: null, chain: Promise.resolve() };
      rec.stopClicks = hands.watchClicks((c) => { if (rec && !ctx.isOwnWindow(c.x, c.y)) grab(c); });
      rec.timer = setInterval(() => grab(null), 2500);
      grab(null);
    },
    cancel() {
      const mine = rec;
      rec = null;
      if (!mine) return;
      clearInterval(mine.timer);
      mine.stopClicks();
      mine.frames = [];
    },
    /** Stops and returns the pictures to learn from, oldest first. */
    async stop() {
      if (!rec) return [];
      const mine = rec;
      clearInterval(mine.timer);
      mine.stopClicks();
      await grab(null); // how things looked at the end
      if (rec !== mine) return [];
      rec = null;
      const sample = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round(i * (list.length - 1) / (n - 1))]));
      const clicks = sample(mine.frames.filter((f) => f.click), MAX_SHOWN - 4);
      const others = sample(mine.frames.filter((f) => !f.click), Math.max(4, MAX_SHOWN - clicks.length));
      return [...clicks, ...others].sort((a, b) => a.t - b.t);
    },
  };
}

function skills(dir) {
  const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'task';
  return {
    dir,
    list() {
      try {
        return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
          const first = fs.readFileSync(path.join(dir, f), 'utf8').split('\n')[0].replace(/^#\s*/, '').trim();
          return { file: path.join(dir, f), title: first || f.replace(/\.md$/, '') };
        });
      } catch { return []; }
    },
    save(name, title, body) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, slug(name) + '.md');
      fs.writeFileSync(file, `# ${title}\n\n${body.trim()}\n`);
      return file;
    },
  };
}

module.exports = { recorder, skills };
