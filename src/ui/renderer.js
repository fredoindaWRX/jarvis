const $ = (id) => document.getElementById(id);
const body = document.body;
const messages = $('messages');
const input = $('input');
const statusEl = $('status');
let settings = {};
let busy = false;
let teaching = false;
let voiceState = 'idle';
let activity = '';
let toastTimer = null;

// ---------- orb artwork ----------
for (const el of document.querySelectorAll('.orb')) el.appendChild($('orb-art').content.cloneNode(true));

// ---------- drag to move, click to open ----------
function draggable(el, onClick) {
  let start = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.window-actions')) return;
    start = { sx: e.screenX, sy: e.screenY, ox: e.screenX - window.screenX, oy: e.screenY - window.screenY, moved: false };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!start) return;
    if (!start.moved && Math.hypot(e.screenX - start.sx, e.screenY - start.sy) < 5) return;
    start.moved = true;
    window.jarvis.moveTo(e.screenX - start.ox, e.screenY - start.oy);
  });
  el.addEventListener('pointerup', () => {
    const wasClick = start && !start.moved;
    start = null;
    if (wasClick && onClick) onClick();
  });
  el.addEventListener('pointercancel', () => { start = null; });
  el.addEventListener('lostpointercapture', () => { start = null; });
}
draggable($('orb'), () => window.jarvis.setState('panel'));
$('orb').addEventListener('click', (e) => {
  if (e.detail === 0) window.jarvis.setState('panel'); // keyboard or assistive technology
});
draggable($('header'), null);
$('t-min').addEventListener('click', () => window.jarvis.setState('orb'));

// ---------- messages ----------
function escapeHtml(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function renderMarkdown(text) {
  const parts = text.split(/```(?:[\w-]*)\n?([\s\S]*?)```/g); // odd indexes are code blocks
  return parts.map((part, i) => {
    if (i % 2) return `<pre><code>${escapeHtml(part.replace(/\n$/, ''))}</code></pre>`;
    return escapeHtml(part)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  }).join('');
}
function add(kind, text, html) {
  messages.querySelector('.empty')?.remove();
  const el = document.createElement('div');
  el.className = 'msg ' + kind;
  if (html) el.innerHTML = html; else el.textContent = text;
  messages.appendChild(el);
  messages.scrollTop = messages.scrollHeight;
  return el;
}
function showEmpty() {
  messages.innerHTML = `<div class="empty">
    <h1>What are you working on?</h1>
    <p id="empty-hint"></p>
    <p>Drop a recording here to ask about it.</p>
    <p class="shortcut"><kbd>Alt + J</kbd> &nbsp; Show or hide Raiku</p>
  </div>`;
  updateHint();
}
function updateHint() {
  const hint = $('empty-hint');
  if (!hint) return;
  if (settings.paused) hint.textContent = 'Type a message or resume from the tray.';
  else if (voiceState === 'error') hint.textContent = 'Type a message to get started.';
  else hint.textContent = settings.wakeWord ? 'Say “Raiku”, use the mic, or type a message.' : 'Use the mic or type a message.';
}
showEmpty();

// ---------- speaking ----------
// The main process turns each sentence into sound with a natural voice and sends it back as 'audio'.
const audioQueue = [];
let playing = null;
function playNext() {
  if (playing || !audioQueue.length) return;
  const next = audioQueue.shift();
  const url = URL.createObjectURL(new Blob([next.wav], { type: 'audio/wav' }));
  const audio = new Audio(url);
  // A sentence read from a web page: tell the browser which one is sounding, and for how long, so it can highlight it.
  if (next.tag) audio.onplaying = () => window.jarvis.reading(next.tag, audio.duration * 1000);
  const done = () => {
    if (playing !== audio) return;
    URL.revokeObjectURL(url);
    playing = null;
    playNext();
  };
  playing = audio;
  audio.onended = done;
  audio.onerror = done;
  audio.play().catch(done);
}
function speak(text) {
  if (!settings.speak) return;
  const plain = text.replace(/```[\s\S]*?```/g, ' (code on screen) ').replace(/[*_`#>]/g, '').trim();
  if (plain) window.jarvis.say(plain.slice(0, 20000)); // long enough to read a whole lesson aloud; sending a message or the mic stops it
}
function silence() {
  audioQueue.length = 0;
  if (playing) { const audio = playing; playing = null; audio.pause(); URL.revokeObjectURL(audio.src); }
  window.speechSynthesis?.cancel();
}
function stopSpeaking() {
  window.jarvis.stopSpeech();
  silence();
}
// Only fall back to a local system voice. A default voice may use a cloud service.
function pickVoice() {
  const voices = (window.speechSynthesis?.getVoices() || []).filter((v) => v.localService);
  return voices.find((v) => /George|Ryan|en-GB/i.test(v.name + v.lang)) || voices.find((v) => /^en/i.test(v.lang)) || null;
}
function speakWithSystemVoice(text) {
  const v = pickVoice();
  if (!v) {
    if (!messages.querySelector('.no-voice')) add('note no-voice', 'Install a local English voice to hear replies.');
    return;
  }
  const u = new SpeechSynthesisUtterance(text.replace(/\bRaiku\b/gi, 'Rye-koo'));
  u.voice = v;
  u.rate = 1.05;
  speechSynthesis.speak(u);
}
// Chromium may populate the voice list asynchronously.
window.speechSynthesis?.getVoices();

// ---------- sending ----------
function send() {
  if (busy) { window.jarvis.stop(); return; }
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  input.style.height = 'auto';
  stopSpeaking();
  window.jarvis.send(text);
}
$('send').addEventListener('click', send);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!busy && !e.repeat) send();
  }
});
function resizeInput() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight + 2, 110) + 'px'; }
input.addEventListener('input', resizeInput);
$('mic').addEventListener('click', () => {
  stopSpeaking();
  window.jarvis.listen();
  statusEl.textContent = 'Starting microphone…';
});
$('t-teach').addEventListener('click', () => { stopSpeaking(); window.jarvis.teach(); });
// Dropping a file on Raiku puts its location in the message box, ready for "watch this" or "what is this?"
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const paths = [...(e.dataTransfer?.files || [])].map((f) => window.jarvis.pathFor(f)).filter(Boolean);
  if (!paths.length) return;
  input.value = (input.value ? input.value.trimEnd() + ' ' : '') + paths.map((p) => '"' + p + '"').join(' ') + ' ';
  resizeInput();
  input.focus();
});
$('t-new').addEventListener('click', () => {
  stopSpeaking();
  window.jarvis.newChat();
  showEmpty();
  input.focus();
});

// ---------- toggles ----------
function renderControls() {
  const paused = !!settings.paused;
  const watching = !!settings.watch && !paused;
  const listening = voiceState === 'listening' && !paused;
  const takingVoice = listening || voiceState === 'transcribing';
  body.classList.toggle('watching', watching);
  body.classList.toggle('listening', listening);
  body.classList.toggle('teaching', teaching && !paused);
  body.classList.toggle('busy', busy);
  for (const btn of document.querySelectorAll('.tool[data-key]')) {
    const key = btn.dataset.key;
    btn.disabled = paused && (key === 'watch' || key === 'wakeWord');
    const on = !!settings[key] && !btn.disabled;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  $('t-teach').classList.toggle('on', teaching && !paused);
  $('t-teach').setAttribute('aria-pressed', String(teaching && !paused));
  $('t-teach').disabled = paused || busy || takingVoice;
  $('mic').disabled = paused || busy || takingVoice;
  $('t-new').disabled = busy || teaching || takingVoice;
  $('send').title = busy ? 'Stop' : 'Send';
  $('send').setAttribute('aria-label', $('send').title);
  let label = watching ? 'Watching your screen' : 'Standing by';
  if (voiceState === 'error') label = 'Microphone unavailable';
  if (teaching) label = 'Learning your task';
  if (listening) label = 'Listening…';
  if (voiceState === 'transcribing') label = 'Transcribing…';
  if (busy) label = activity || 'Thinking…';
  if (paused) label = busy ? 'Paused · ' + label : 'Paused · Resume from the tray';
  statusEl.textContent = label;
  statusEl.title = label;
  updateHint();
}
function applySettings(s) {
  if (settings.speak && !s.speak) stopSpeaking();
  if (s.paused) { teaching = false; voiceState = 'idle'; }
  settings = s;
  renderControls();
}
for (const btn of document.querySelectorAll('.tool[data-key]')) {
  btn.addEventListener('click', () => window.jarvis.setSetting(btn.dataset.key, !settings[btn.dataset.key]));
}
window.jarvis.getSettings().then((s) => {
  if (!Object.keys(settings).length) applySettings(s);
});

// ---------- suggestion bubble ----------
function hideToast() {
  clearTimeout(toastTimer);
  if (body.dataset.state === 'toast') window.jarvis.setState('orb');
}
$('toast').addEventListener('click', (e) => {
  clearTimeout(toastTimer);
  window.jarvis.setState(e.target.id === 'toast-close' ? 'orb' : 'panel');
});

// ---------- permission cards ----------
const previews = new WeakMap();
function clearPreview(card) {
  const preview = previews.get(card);
  if (!preview) return;
  previews.delete(card);
  if (preview.image) {
    preview.image.onload = preview.image.onerror = null;
    preview.image.removeAttribute('src');
  }
  preview.canvas.onclick = preview.canvas.onkeydown = null;
  preview.canvas.width = 0; // free the backing store, including the screen pixels
  preview.canvas.remove();
}
function drawMarker(ctx, px, py) {
  ctx.save();
  ctx.translate(px, py);
  ctx.beginPath();
  ctx.arc(0, 0, 13, 0, 2 * Math.PI);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.moveTo(dx * 6, dy * 6);
    ctx.lineTo(dx * 21, dy * 21);
  }
  ctx.strokeStyle = '#08111b';
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = '#ffbf54';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}
function showTarget(card, { jpeg, x, y, width, height }) {
  if (typeof jpeg !== 'string' || !jpeg || /[^a-zA-Z0-9+/=]/.test(jpeg) ||
      ![x, y, width, height].every(Number.isFinite) || x < 0 || x >= width || y < 0 || y >= height) return;
  const canvas = document.createElement('canvas');
  canvas.width = 672;
  canvas.height = 240;
  canvas.className = 'target';
  canvas.tabIndex = 0;
  canvas.title = 'Click to adjust the target. Use the arrow keys for one pixel at a time. Home resets.';
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  card.insertBefore(canvas, card.querySelector('.detail'));
  const image = new Image();
  const preview = { canvas, image };
  previews.set(card, preview);
  image.onerror = () => clearPreview(card);
  image.onload = () => {
    if (!previews.has(card)) return;
    // Crop around the action. At a screen edge keep the marker visible and show more of the opposite side.
    const scale = 1.5;
    const offset = (span, size, p) => size <= span - 48 ? (span - size) / 2 :
      Math.max(span - size - 24, Math.min(24, span / 2 - p));
    const left = offset(canvas.width, width * scale, x * scale);
    const top = offset(canvas.height, height * scale, y * scale);
    ctx.drawImage(image, left, top, width * scale, height * scale);
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    preview.image = null;
    const detail = card.querySelector('.detail');
    const original = detail.textContent;
    let params;
    try { params = JSON.parse(original); } catch {} // keep custom plain-text tool summaries
    let patch;
    function move(tx, ty) {
      if (!Number.isInteger(tx) || !Number.isInteger(ty) || tx < 0 || tx >= width || ty < 0 || ty >= height) return;
      const px = left + tx * scale, py = top + ty * scale;
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return;
      // Restore the previous marker without retaining the entire source image.
      if (patch) ctx.putImageData(patch.pixels, patch.left, patch.top);
      patch = { left: Math.floor(px) - 26, top: Math.floor(py) - 26 };
      patch.pixels = ctx.getImageData(patch.left, patch.top, 52, 52);
      drawMarker(ctx, px, py);
      canvas.setAttribute('aria-label', `Target at (${tx}, ${ty}). ${canvas.title}`);
      preview.point = tx === x && ty === y ? null : { x: tx, y: ty };
      if (!preview.point) detail.textContent = original;
      else if (params?.x === x && params?.y === y) detail.textContent = JSON.stringify({ ...params, ...preview.point }, null, 2);
      else detail.textContent = `Adjusted target (${tx}, ${ty})\nOriginal proposal\n${original}`;
    }
    move(x, y);
    canvas.onclick = (event) => {
      const rect = canvas.getBoundingClientRect();
      const px = (event.clientX - rect.left) * canvas.width / rect.width;
      const py = (event.clientY - rect.top) * canvas.height / rect.height;
      move(Math.round((px - left) / scale), Math.round((py - top) / scale));
    };
    canvas.onkeydown = (event) => {
      const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
      const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
      if (!dx && !dy && event.key !== 'Home') return;
      event.preventDefault();
      if (event.key === 'Home') move(x, y);
      else move((preview.point?.x ?? x) + dx, (preview.point?.y ?? y) + dy);
    };
  };
  image.src = 'data:image/jpeg;base64,' + jpeg;
}
function permissionCard({ id, tool, summary, canAlways, target }) {
  messages.querySelector('.empty')?.remove();
  const card = document.createElement('div');
  card.className = 'permit';
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', 'Permission request');
  const local = tool.startsWith('local:');
  if (local) {
    card.classList.add('local');
    card.setAttribute('aria-label', 'Local Qwen permission request');
    card.innerHTML = `<div class="what">Local Qwen requests ${escapeHtml(tool.slice(6))}</div>
      <div class="detail" role="region" aria-label="Full operation" tabindex="0"></div>
      <div class="row"><button class="yes" data-a="allow">Allow once</button><button data-a="deny">Deny</button></div>`;
  } else if (tool === 'hands') {
    card.innerHTML = `<div class="what">RAIKU WANTS TO USE YOUR MOUSE AND KEYBOARD</div><div class="detail"></div>
      <div class="hint">I'll tuck myself away while I work. Press Esc at any time to stop me.</div>
      <div class="row"><button class="yes" data-a="task">Allow for this task</button><button data-a="allow">Just this step</button><button data-a="deny">Deny</button></div>`;
    summary = 'First step: ' + summary;
  } else
  card.innerHTML = `<div class="what">RAIKU WANTS TO USE: ${escapeHtml(tool.toUpperCase())}</div><div class="detail"></div>
    <div class="row"><button class="yes" data-a="allow">Allow</button>${canAlways ? '<button data-a="always">Always allow</button>' : ''}<button data-a="deny">Deny</button></div>`;
  card.querySelector('.detail').textContent = summary;
  if (target && (tool === 'local:click' || tool === 'local:scroll')) showTarget(card, target);
  card.addEventListener('click', (e) => {
    const answer = e.target.dataset?.a;
    if (!answer || card.classList.contains('done')) return;
    if (local && answer !== 'allow' && answer !== 'deny') return;
    const point = previews.get(card)?.point;
    if (answer === 'allow' && point) window.jarvis.permissionReply(id, answer, point);
    else window.jarvis.permissionReply(id, answer);
    clearPreview(card);
    card.classList.add('done');
    card.querySelector('.what').textContent += answer === 'deny' ? ' — DENIED' : ' — ALLOWED';
    activity = '';
    renderControls();
  });
  messages.appendChild(card);
  messages.scrollTop = messages.scrollHeight;
}

// ---------- events from the main process ----------
window.jarvis.onEvent((ev) => {
  switch (ev.type) {
    case 'state':
      body.dataset.state = ev.state;
      if (ev.state === 'panel') setTimeout(() => input.focus(), 50);
      break;
    case 'settings': applySettings(ev.settings); break;
    case 'busy':
      busy = ev.busy;
      activity = '';
      if (!busy) {
        for (const card of messages.querySelectorAll('.permit:not(.done)')) {
          clearPreview(card);
          card.classList.add('done');
          card.querySelector('.what').textContent += ' — CANCELED';
        }
      }
      renderControls();
      break;
    case 'user': add('user', ev.text); break;
    case 'text': add('jarvis', null, renderMarkdown(ev.text)); speak(ev.text); break;
    case 'activity':
      // Transient model stages belong in the status line, not in chat history.
      if (busy) { activity = ev.text; renderControls(); }
      break;
    case 'tool':
      add('note', ev.summary ? `${ev.tool} · ${ev.summary}` : ev.tool);
      activity = `Using ${ev.tool}…`;
      renderControls();
      break;
    case 'audio': if (settings.speak || ev.tag) { audioQueue.push({ wav: ev.wav, tag: ev.tag }); playNext(); } break;
    case 'quiet': silence(); break;
    case 'say': if (settings.speak) speakWithSystemVoice(ev.text); break;
    case 'error': add('error', ev.message); break;
    case 'note': add('note', ev.text); activity = ev.text; renderControls(); break;
    case 'detail': add('jarvis', null, renderMarkdown(ev.text)); break; // shown, not spoken
    case 'teach':
      teaching = ev.on && !settings.paused;
      renderControls();
      break;
    case 'permission':
      permissionCard(ev);
      activity = 'Waiting for your approval';
      renderControls();
      break;
    case 'suggestion':
      if (settings.paused) break;
      add('jarvis suggestion', null, renderMarkdown(ev.text));
      $('toast-text').textContent = ev.text;
      speak(ev.text);
      clearTimeout(toastTimer);
      toastTimer = setTimeout(hideToast, 20000);
      break;
    case 'voice':
      voiceState = settings.paused ? 'idle' : ev.status;
      if (voiceState === 'error') add('note', 'Voice input: ' + ev.message);
      renderControls();
      break;
  }
});
