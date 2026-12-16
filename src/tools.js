// Raiku's own tools, on top of the ones Claude Code brings: seeing and controlling the screen, watching a
// recording, and being shown a task. `kind` decides the approval: 'read' tools run freely, 'hands' tools (anything
// that moves the mouse or types) need the user's go-ahead for the task.
const hands = require('./hands');
const video = require('./video');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const picture = (jpeg) => ({ type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' });
const words = (text) => ({ type: 'text', text });

/**
 * ctx: { look(screenNumber?) -> { jpeg, width, height, screen, screens, toScreen(x, y) } , note(text), signal?() -> AbortSignal, teachAfterThisReply(), pressingEscape(fn) }
 * Returns a function taking zod and giving the tool definitions.
 */
function build(ctx) {
  return (z) => {
  let view = null; // the screenshot the model last saw: click coordinates refer to it

  async function look(label, screenNumber) {
    view = await ctx.look(screenNumber);
    if (!view) throw new Error('The screen could not be captured.');
    const which = view.screens > 1 ? ` This is screen ${view.screen} of ${view.screens}, counted from the left; pass "screen" to the screenshot tool to look at another.` : '';
    return [words(`${label} The screen is ${view.width} x ${view.height} in this picture; x and y for click and scroll are pixels in it.${which}`), picture(view.jpeg)];
  }
  function point(x, y) {
    if (!view) throw new Error('Take a screenshot first, so the coordinates mean something.');
    if (x < 0 || y < 0 || x >= view.width || y >= view.height || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`(${x}, ${y}) is outside the ${view.width} x ${view.height} screenshot.`);
    return view.toScreen(x, y);
  }
  const fail = (err) => ({ content: [words('That did not work: ' + String(err && err.message ? err.message : err))], isError: true });
  const safely = (fn) => async (args) => { try { ctx.ensureActive(); return { content: await fn(args) }; } catch (err) { return fail(err); } };

  return [
    {
      name: 'screenshot', kind: 'read',
      description: 'Look at the user\'s screen as it is right now. Do this before clicking, and whenever you need to check what happened.',
      shape: { screen: z.number().optional().describe('Which screen, counted from the left starting at 1, when there is more than one. Leave out to stay on the current one (at first, the one the pointer is on).') },
      handler: safely(({ screen }) => look('Here is the screen now.', screen)),
    },
    {
      name: 'click', kind: 'hands',
      description: 'Click on the screen at a point of the latest screenshot. Returns a new screenshot taken just after.',
      shape: { x: z.number(), y: z.number(), button: z.enum(['left', 'right', 'double']).optional().describe('left by default; double for a double-click') },
      handler: safely(async ({ x, y, button }) => {
        const p = point(x, y);
        await hands.click(p.x, p.y, button || 'left');
        await wait(700);
        return look('Clicked.');
      }),
    },
    {
      name: 'type_text', kind: 'hands',
      description: 'Type text with the keyboard into whatever has the focus. Click the field first. Newlines press Enter, tabs press Tab. Never use this for passwords or card numbers. Returns a new screenshot.',
      shape: { text: z.string() },
      handler: safely(async ({ text }) => {
        await hands.type(text);
        await wait(400);
        return look('Typed.');
      }),
    },
    {
      name: 'press_key', kind: 'hands',
      description: 'Press a key or a combination, such as "enter", "tab", "ctrl+s", "cmd+s" on macOS, "alt+tab", "ctrl+shift+t", "win", "f5", "down". Returns a new screenshot.',
      shape: { keys: z.string() },
      handler: safely(async ({ keys }) => {
        await ctx.pressingEscape(/esc/i.test(keys), () => hands.key(keys));
        await wait(600);
        return look('Pressed ' + keys + '.');
      }),
    },
    {
      name: 'scroll', kind: 'hands',
      description: 'Turn the mouse wheel with the pointer at a point of the latest screenshot. A positive amount scrolls down, a negative one up; 3 is about a third of a page. Returns a new screenshot.',
      shape: { x: z.number(), y: z.number(), amount: z.number() },
      handler: safely(async ({ x, y, amount }) => {
        const p = point(x, y);
        await hands.scroll(p.x, p.y, amount);
        await wait(500);
        return look('Scrolled.');
      }),
    },
    {
      name: 'watch_video', kind: 'read',
      description: 'Watch a video or sound recording stored on this PC (mp4, webm, mov, m4a, mp3, wav; not mkv): returns what is said, with timestamps, and still frames of the picture. The first look at a long recording takes a few minutes while the speech is worked out; after that it is quick. To study one part closely, call again with start_seconds and end_seconds: the frames are then spread over that part only, and sharper.',
      shape: {
        path: z.string().describe('Full path of the file'),
        start_seconds: z.number().optional(),
        end_seconds: z.number().optional(),
        frames: z.number().optional().describe('How many still frames to look at, 0 to 30. Default 16; use 0 when only the words matter.'),
      },
      handler: safely(async ({ path, start_seconds, end_seconds, frames }) => {
        const r = await video.watch({ file: path, start: start_seconds, end: end_seconds, frames: frames == null ? 16 : frames, note: ctx.note, signal: ctx.signal?.() });
        const out = [words(`Recording: ${path}\nLength ${video.clock(r.duration)}. This is the part from ${video.clock(r.from)} to ${video.clock(r.to)}. ${r.hasPicture ? '' : 'It has no picture, only sound. '}Quote times as shown here.`)];
        if (r.transcript === null) out.push(words('It has no sound track that could be decoded, so there are no words.'));
        else if (!r.transcript.length) out.push(words('Nobody speaks in this part.'));
        else out.push(words('What is said:\n' + r.transcript.map((l) => `[${video.clock(l.t)}] ${l.text}`).join('\n')));
        for (const f of r.frames) { out.push(words(`Picture at ${video.clock(f.time)}:`)); out.push(picture(f.jpeg)); }
        return out;
      }),
    },
    {
      name: 'start_teaching', kind: 'read',
      description: 'Start watching the user carry out a task on their screen so you can learn it and repeat it later. Use it when they say something like "watch me do this" or "let me show you how". Watching begins when your reply ends, and stops when the user says "Raiku" or clicks the lightning bolt.',
      shape: {},
      handler: safely(async () => {
        ctx.teachAfterThisReply();
        return [words('Watching starts as soon as this reply ends. Tell the user, in one short sentence, to go ahead, and to say "Raiku" or click the lightning bolt when they have finished. Say nothing else.')];
      }),
    },
  ];
  };
}

module.exports = { build };
