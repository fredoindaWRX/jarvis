const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const createHands = require('../src/hands-native');

// Never open a real desktop or subscribe to real input in these tests.
function mockDesktop(options = {}) {
  const events = [];
  const record = name => (...args) => { events.push([name, ...args]); };
  const keyboard = { type: record('type'), click: record('key'), setKeyboardDelay() {} };
  const mouse = {
    setMousePosition: record('move'), currentMousePosition: () => ({ x: 8, y: -5 }),
    click: record('click'), doubleClick: record('double'), scrollDown: record('down'),
    scrollUp: record('up'), setMouseDelay() {},
  };
  const hook = new EventEmitter();
  hook.start = record('start');
  hook.stop = record('stop');
  const hands = createHands({
    platform: 'linux', env: { DISPLAY: ':1' }, trusted: () => true,
    loadNut() {
      events.push(['load']);
      return {
        Key: { Escape: 0, LeftCmd: 1, LeftControl: 2, LeftShift: 3, S: 4, Num2: 5, Enter: 6, Tab: 7, LeftSuper: 8 },
        Button: { LEFT: 0, RIGHT: 1 },
        providerRegistry: { getKeyboard: () => keyboard, getMouse: () => mouse },
      };
    },
    loadHook: () => hook,
    ...options,
  });
  return { hands, events, hook, keyboard, mouse };
}

test('native pointer calls load lazily and preserve move + action order', async () => {
  const { hands, events } = mockDesktop();
  assert.deepEqual(events, []);
  await Promise.all([hands.click(-5.8, 90, 'right'), hands.click(12, 4, 'double'), hands.scroll(1, 2, -3), hands.scroll(8, 4, 5)]);
  assert.deepEqual(await hands.position(), { x: 8, y: -5 });
  await assert.rejects(hands.click(Infinity, 0), /position/);
  assert.deepEqual(events, [
    ['load'], ['move', { x: -6, y: 90 }], ['click', 1], ['move', { x: 12, y: 4 }], ['double', 0],
    ['move', { x: 1, y: 2 }], ['up', 3], ['move', { x: 8, y: 4 }], ['down', 5],
  ]);
});

test('native shortcuts use platform modifiers, validate the whole chord and normalize CRLF', async () => {
  const { hands, events } = mockDesktop({ platform: 'darwin' });
  await hands.key('cmd + shift + S');
  await hands.key('ctrl+2');
  await hands.key('esc');
  await assert.rejects(hands.key('a+s'), /modifiers/);
  await assert.rejects(hands.key('cmd+unknown'), /modifiers/);
  await assert.rejects(hands.key('cmd+meta+s'), /Repeated/);
  await hands.type('é\r\n\t😀');
  assert.deepEqual(events, [
    ['load'], ['key', 1, 3, 4], ['key', 2, 5], ['key', 0], ['type', 'é'], ['key', 6], ['key', 7], ['type', '😀'],
  ]);
  const linux = mockDesktop();
  await linux.hands.key('super+s');
  assert.deepEqual(linux.events.at(-1), ['key', 8, 4]);
});

test('Escape cancels typing and queued gestures, then accepts a fresh task', async () => {
  const { hands, keyboard, events } = mockDesktop();
  keyboard.type = c => { events.push(['type', c]); hands.stop(); };
  const pending = [hands.type('abcd'), hands.click(8, 8)];
  await Promise.all(pending.map(p => assert.rejects(p, /stopped/)));
  await hands.key('enter');
  assert.deepEqual(events, [['load'], ['type', 'a'], ['key', 6]]);
});

test('Escape between move and click prevents a click', async () => {
  const { hands, mouse, events } = mockDesktop();
  mouse.setMousePosition = () => hands.stop();
  await assert.rejects(hands.click(5, 6), /stopped/);
  assert.deepEqual(events, [['load']]);
});

test('mac permission denial, Wayland and headless sessions fail before loading input modules', async () => {
  for (const options of [{ platform: 'darwin', trusted: () => false }, { env: { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-1' } }, { env: {} }]) {
    const { hands, events } = mockDesktop(options);
    await assert.rejects(hands.click(5, 6), /Accessibility|X11/);
    assert.deepEqual(events, []);
  }
});

test('teaching subscribes only to mouse presses and removes the listener on stop', () => {
  const { hands, hook, events } = mockDesktop();
  const stop = hands.watchClicks(point => events.push(point));
  assert.deepEqual(hook.eventNames(), ['mousedown']);
  for (const button of [1, 2, 3]) hook.emit('mousedown', { x: -9, y: 23, button, altKey: true });
  stop();
  stop();
  assert.deepEqual(hook.eventNames(), []);
  assert.deepEqual(events, [['start'], { x: -9, y: 23, button: 'left' }, { x: -9, y: 23, button: 'right' }, ['stop']]);
});

test('unavailable click markers leave periodic frame recording usable', t => {
  t.mock.method(console, 'warn', () => {});
  const { hands, hook } = mockDesktop();
  hook.start = () => { throw new Error('No permission'); };
  const stop = hands.watchClicks(() => assert.fail('unexpected click'));
  assert.deepEqual(hook.eventNames(), []);
  assert.doesNotThrow(stop);
});

test('Windows stop closes the active pipe and old replies cannot interfere with a new task', async t => {
  const children = [];
  t.mock.method(require('node:child_process'), 'spawn', () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = new EventEmitter();
    child.lines = [];
    child.stdin.write = line => child.lines.push(line.trim());
    child.stdin.end = () => { child.closed = true; };
    child.kill = () => child.emit('exit');
    children.push(child);
    return child;
  });
  const hands = require('../src/hands-win32');
  const typing = hands.type('1234567😀abc');
  const old = children[0];
  old.stdout.emit('data', 'READY\r\n');
  await tick();
  assert.equal(Buffer.from(old.lines[0].slice(5), 'base64').toString(), '1234567😀');
  hands.stop();
  assert.equal(old.closed, true);
  const pending = hands.position();
  const fresh = children[1];
  fresh.stdout.emit('data', 'READY\r\n');
  await tick();
  old.stdout.emit('data', 'OK\r\n');
  old.emit('exit');
  fresh.stdout.emit('data', 'OK -13 2\r\n');
  await assert.rejects(typing, /stopped/);
  assert.equal(old.lines.length, 1);
  assert.deepEqual(await pending, { x: -13, y: 2 });
  hands.stop();
  fresh.emit('exit');
});
