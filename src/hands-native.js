// macOS and X11. Loading the native modules can trigger OS permission checks.
// Only load them when a control request is approved or a demonstration starts.
const { setImmediate: yieldToUI } = require('node:timers/promises');

function comboKeys(combo, Key, platform) {
  const meta = platform === 'darwin' ? 'LeftCmd' : 'LeftSuper';
  const modifiers = {
    ctrl: 'LeftControl', control: 'LeftControl', shift: 'LeftShift', alt: 'LeftAlt', option: 'LeftAlt',
    cmd: meta, command: meta, meta, super: meta, win: meta, windows: meta,
  };
  const names = {
    enter: 'Enter', return: 'Enter', tab: 'Tab', space: 'Space', esc: 'Escape', escape: 'Escape',
    backspace: 'Backspace', del: 'Delete', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
    pageup: 'PageUp', pagedown: 'PageDown', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
    printscreen: 'Print', capslock: 'CapsLock', minus: 'Minus', plus: 'Equal', equals: 'Equal',
    comma: 'Comma', period: 'Period', slash: 'Slash',
  };
  const parts = String(combo).toLowerCase().replace(/\s+/g, '').split('+');
  const keys = parts.map((part, i) => {
    let name = modifiers[part];
    if (!name && i === parts.length - 1) {
      if (/^[0-9]$/.test(part)) name = 'Num' + part;
      else if (/^(?:[a-z]|f[1-9]|f1[0-9]|f2[0-4])$/.test(part)) name = part.toUpperCase();
      else name = names[part];
    }
    if (!Number.isInteger(Key[name])) throw new Error('Use modifiers followed by a key, such as "ctrl+s" or "enter".');
    return Key[name];
  });
  if (new Set(keys).size !== keys.length) throw new Error('Repeated key in shortcut.');
  return keys;
}

module.exports = function nativeHands({
  platform = process.platform, env = process.env,
  trusted = () => require('electron').systemPreferences.isTrustedAccessibilityClient(false),
  loadNut = () => require('@nut-tree-fork/nut-js'),
  loadHook = () => require('uiohook-napi').uIOhook,
} = {}) {
  function checkDesktop() {
    if (platform === 'darwin') {
      if (!trusted()) throw new Error('Enable Accessibility for Raiku in System Settings → Privacy & Security.');
    } else if (platform !== 'linux' || !env.DISPLAY || env.XDG_SESSION_TYPE === 'wayland' || env.WAYLAND_DISPLAY) {
      throw new Error('Raiku needs an X11 desktop for mouse and keyboard control on Linux.');
    }
  }

  let devices;
  function getDevices() {
    checkDesktop();
    if (!devices) {
      try {
        const { Key, Button, providerRegistry } = loadNut();
        const keyboard = providerRegistry.getKeyboard();
        const mouse = providerRegistry.getMouse();
        keyboard.setKeyboardDelay(8);
        mouse.setMouseDelay(10);
        devices = { Key, Button, keyboard, mouse };
      } catch (err) {
        throw new Error('Could not load the native mouse and keyboard module. ' + err.message);
      }
    }
    return devices;
  }

  // Serialize actions so two requests cannot move the pointer between a move and its click.
  // Escape invalidates queued actions as well as work in progress.
  let generation = 0;
  let tail = Promise.resolve();
  function run(fn) {
    const task = generation;
    function check() { if (task !== generation) throw new Error('Desktop control stopped.'); }
    const action = tail.then(() => {
      check();
      return fn(getDevices(), check);
    });
    tail = action.catch(() => {});
    return action;
  }

  function move(mouse, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid pointer position.');
    return mouse.setMousePosition({ x: Math.round(x), y: Math.round(y) });
  }

  function watchClicks(onClick) {
    // A missing hook still leaves the periodic demonstration frames available.
    let hook;
    function pressed({ button, x, y }) {
      if (button === 1 || button === 2) onClick({ button: button === 1 ? 'left' : 'right', x, y });
    }
    try {
      checkDesktop();
      hook = loadHook();
      hook.on('mousedown', pressed);
      hook.start();
    } catch (err) {
      hook?.off('mousedown', pressed);
      console.warn('Click markers unavailable during teaching.', err.message);
      return () => {};
    }
    return () => {
      if (!hook) return;
      hook.off('mousedown', pressed);
      try { hook.stop(); } catch (err) { console.warn('Could not stop click monitoring.', err.message); }
      hook = null;
    };
  }

  return {
    position: () => run(({ mouse }) => mouse.currentMousePosition()),
    move: (x, y) => run(({ mouse }) => move(mouse, x, y)),
    click: (x, y, kind = 'left') => run(async ({ mouse, Button }, check) => {
      await move(mouse, x, y);
      check();
      if (kind === 'double') return mouse.doubleClick(Button.LEFT);
      return mouse.click(kind === 'right' ? Button.RIGHT : Button.LEFT);
    }),
    scroll: (x, y, notches) => run(async ({ mouse }, check) => {
      if (!Number.isFinite(notches)) throw new Error('Invalid scroll amount.');
      await move(mouse, x, y);
      check();
      const n = Math.round(notches);
      if (n > 0) return mouse.scrollDown(n);
      if (n < 0) return mouse.scrollUp(-n);
    }),
    key: (combo) => run(({ keyboard, Key }) => keyboard.click(...comboKeys(combo, Key, platform))),
    type: (text) => run(async ({ keyboard, Key }, check) => {
      // Native typeString is synchronous. Yield after every character so Escape stays responsive.
      for (const c of String(text).replace(/\r\n?/g, '\n')) {
        check();
        if (c === '\n' || c === '\t') await keyboard.click(c === '\n' ? Key.Enter : Key.Tab);
        else await keyboard.type(c);
        await yieldToUI();
      }
    }),
    stop: () => { generation++; },
    watchClicks,
  };
};
