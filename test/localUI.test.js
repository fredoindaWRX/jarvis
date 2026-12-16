const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the shipped renderer in a fresh, offline context for each test. Mock only
// the DOM operations it needs, plus the preload bridge. No Electron or desktop.
const ui = file => fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', file), 'utf8');
const renderer = new vm.Script(ui('renderer.js'), { filename: 'renderer.js' });
function element() {
  const classes = new Set(), fields = {};
  return {
    attrs: {}, dataset: {}, listeners: {}, children: [],
    classList: {
      add: key => classes.add(key),
      contains: key => classes.has(key),
      toggle: (key, on) => on ? classes.add(key) : classes.delete(key),
    },
    addEventListener(event, fn) { this.listeners[event] = fn; },
    setAttribute(key, value) { this.attrs[key] = value; },
    appendChild(child) { this.children.push(child); },
    insertBefore(child, ref) {
      assert.equal(ref, this.querySelector('.detail'));
      this.children.push(child);
      child.remove = () => this.children.splice(this.children.indexOf(child), 1);
    },
    querySelector(selector) {
      if (!this.innerHTML?.includes('class="' + selector.slice(1) + '"')) return null;
      return fields[selector] ??= { textContent: '', remove() {} };
    },
    querySelectorAll(selector) {
      assert.equal(selector, '.permit:not(.done)');
      return this.children.filter(el => el.className === 'permit' && !el.classList.contains('done'));
    },
  };
}
async function panel(preferLocal = false) {
  const nodes = {}, changes = [], replies = [], images = [];
  class Image {
    constructor() { images.push(this); }
    removeAttribute(name) { delete this[name]; }
  }
  for (const [tag, id] of ui('index.html').matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    nodes[id] = element();
    const key = tag.match(/data-key="([^"]+)"/);
    if (key) nodes[id].dataset.key = key[1];
  }
  const document = {
    body: element(), getElementById: id => nodes[id],
    createElement(tag) {
      const node = element();
      if (tag === 'canvas') {
        const ctx = {
          drawImage(img, ...dimensions) { node.dimensions = dimensions; },
          translate(x, y) { node.marker = [x, y]; },
          save() {}, restore() {}, getImageData() { return {}; }, putImageData() {},
          beginPath() {}, arc() {}, moveTo() {}, lineTo() {}, stroke() { node.drawn = true; },
        };
        node.getContext = () => ctx;
        node.getBoundingClientRect = () => ({ left: 10, top: 20, width: node.width / 2, height: node.height / 2 });
      }
      return node;
    },
    addEventListener() {},
    querySelectorAll(selector) {
      if (selector === '.orb') return [];
      assert.equal(selector, '.tool[data-key]');
      return Object.values(nodes).filter(el => el.dataset.key);
    },
  };
  let emit;
  const jarvis = {
    getSettings: async () => ({ preferLocal }),
    setSetting: (...args) => changes.push(args),
    permissionReply: (...args) => replies.push(args),
    onEvent: fn => { emit = fn; },
  };
  renderer.runInNewContext({ document, window: { jarvis }, Image });
  await Promise.resolve(); // initial getSettings
  function request(tool, summary, id = 7, target) {
    emit({ type: 'permission', id, tool, summary, canAlways: true, target });
    const card = nodes.messages.children.at(-1);
    return { card, click: a => card.listeners.click({ target: { dataset: { a } } }) };
  }
  return { emit, request, changes, replies, images, toggle: nodes['t-local'], status: nodes.status, messages: nodes.messages };
}

test('local progress uses only the live status line and clears when the turn stops', async () => {
  const { emit, status, messages } = await panel(true);
  emit({type:'busy', busy:true});
  for (const text of ['Checking Qwen3.5 4B…', 'Checking vision adapter…', 'Qwen 4B · Reading images…']) {
    emit({type:'activity', text});
    assert.equal(status.textContent, text);
    assert.equal(messages.children.length, 0);
  }
  emit({type:'busy', busy:false});
  emit({type:'activity', text:'Late progress'});
  assert.equal(status.textContent, 'Standing by');
});

test('Local follows preferLocal on startup and after changes from the tray', async () => {
  const { emit, toggle, changes } = await panel(true);
  assert.equal(toggle.attrs['aria-pressed'], 'true');
  assert.ok(toggle.classList.contains('on'));
  toggle.listeners.click();
  emit({ type: 'settings', settings: { preferLocal: false } });
  assert.equal(toggle.attrs['aria-pressed'], 'false');
  assert.ok(!toggle.classList.contains('on'));
  toggle.listeners.click();
  assert.deepEqual(changes, [['preferLocal', false], ['preferLocal', true]]);
});

test('Qwen fallback shows full operation as plain text with only one-time approval or denial', async () => {
  const { request, replies } = await panel(false);
  const summary = 'a'.repeat(6000) + '\n<img src=x>\nEND';
  const { card, click } = request('local:Read<script>', summary);
  assert.match(card.innerHTML, /Local Qwen requests Read&lt;script&gt;/);
  assert.doesNotMatch(card.innerHTML, /<img|<script>/);
  assert.equal(card.querySelector('.detail').textContent, summary);
  assert.deepEqual([...card.innerHTML.matchAll(/data-a="([^"]+)"/g)].map(m => m[1]), ['allow', 'deny']);
  click('always');
  click('task');
  assert.deepEqual(replies, []);
  click('allow');
  click('deny');
  assert.deepEqual(replies, [[7, 'allow']]);
});

test('direct Qwen mode denies individual clicks and cancels outstanding approvals when the turn ends', async () => {
  const { request, emit, replies } = await panel(true);
  emit({ type: 'busy', busy: true });
  request('local:click', 'Click (20, 30)').click('deny');
  const { card, click } = request('local:WebSearch', 'Find a library', 8);
  emit({ type: 'busy', busy: false });
  assert.ok(card.classList.contains('done'));
  click('allow');
  assert.deepEqual(replies, [[7, 'deny']]);
});

const target = { jpeg: '/9j/2Q==', width: 1600, height: 900, x: 720, y: 450 };
test('click and scroll preview marks the exact point and releases the screenshot on either decision', async () => {
  const { images, request } = await panel();
  for (const [tool, point, answer] of [
    ['local:click', target, 'allow'],
    ['local:scroll', { ...target, x: 0, y: 899 }, 'deny'],
  ]) {
    const { card, click } = request(tool, 'Full operation', 7, point);
    const canvas = card.children[0], image = images.at(-1);
    assert.equal(image.src, 'data:image/jpeg;base64,' + point.jpeg);
    image.onload();
    assert.ok(canvas.drawn);
    const [left, top, width, height] = canvas.dimensions;
    assert.deepEqual(canvas.marker, [left + point.x * width / point.width, top + point.y * height / point.height]);
    if (point === target) assert.deepEqual(canvas.marker, [canvas.width / 2, canvas.height / 2]);
    assert.ok(canvas.marker[0] >= 21 && canvas.marker[1] <= canvas.height - 21);
    assert.equal(image.src, undefined);
    click(answer);
    assert.equal(canvas.width, 0);
    assert.equal(card.children.length, 0);
  }
});

test('invalid, unrelated and failed targets keep text approvals, cancellation aborts pending image loads', async () => {
  const { emit, request, images } = await panel();
  request('local:Read', 'No image', 1, target);
  request('local:click', 'Outside bounds', 2, { ...target, x: target.width });
  request('local:scroll', 'Reject URL', 3, { ...target, jpeg: 'https://example.invalid/' });
  assert.equal(images.length, 0);
  const failed = request('local:click', 'Keep this summary', 4, target);
  images[0].onerror();
  assert.equal(failed.card.children.length, 0);
  assert.equal(failed.card.querySelector('.detail').textContent, 'Keep this summary');
  const pending = request('local:scroll', 'Cancel this action', 5, target);
  const canvas = pending.card.children[0], lateLoad = images[1].onload;
  emit({ type: 'busy', busy: false });
  assert.equal(images[1].src, undefined);
  assert.equal(images[1].onload, null);
  lateLoad();
  assert.ok(!canvas.drawn);
  assert.equal(pending.card.children.length, 0);
});

test('preview adjustments update the operation and reach the bridge only on explicit approval', async () => {
  const { request, images, replies } = await panel();
  const summary = JSON.stringify({ x: target.x, y: target.y, amount: -3 });
  for (const [id, answer] of [[1, 'allow'], [2, 'deny'], [3, 'allow']]) {
    const { card, click } = request('local:scroll', summary, id, target);
    images.at(-1).onload();
    const canvas = card.children[0];
    // At half the backing size, move 15 CSS pixels right and 6 CSS pixels up.
    canvas.onclick({ clientX: 10 + 168 + 15, clientY: 20 + 60 - 6 });
    canvas.onkeydown({ key: 'ArrowRight', preventDefault() {} });
    assert.deepEqual(JSON.parse(card.querySelector('.detail').textContent), { x: 741, y: 442, amount: -3 });
    assert.equal(replies.length, id - 1);
    if (id === 3) {
      canvas.onkeydown({ key: 'Home', preventDefault() {} });
      assert.equal(card.querySelector('.detail').textContent, summary);
    }
    click(answer);
    assert.equal(canvas.onclick, null);
    assert.equal(canvas.onkeydown, null);
  }
  assert.deepEqual(structuredClone(replies), [[1, 'allow', { x: 741, y: 442 }], [2, 'deny'], [3, 'allow']]);
});
