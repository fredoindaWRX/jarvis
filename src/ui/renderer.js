const $ = (id) => document.getElementById(id);
const body = document.body;
const messages = $('messages');
const input = $('input');
const statusEl = $('status');
let settings = {};
let busy = false;
let toastTimer = null;

// ---------- orb artwork ----------
for (const el of document.querySelectorAll('.orb')) el.appendChild($('orb-art').content.cloneNode(true));

// ---------- drag to move, click to open ----------
function draggable(el, onClick) {
  let start = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.tools')) return;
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
}
draggable($('orb'), () => window.jarvis.setState('panel'));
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
  messages.innerHTML = '<div class="empty"><b>At your service.</b><br>Ask me anything about what you’re working on.<br>Say “Jarvis”, press the mic, or type.<br>Alt+J opens and hides me.</div>';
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
  if (playing) { const audio = playing; playing = null; audio.pause(); }
  speechSynthesis.cancel();
}
function stopSpeaking() {
  window.jarvis.stopSpeech();
  silence();
}
// Only used when the natural voice is unavailable: the built-in Windows voice.
function pickVoice() {
  const voices = speechSynthesis.getVoices();
  return voices.find((v) => /George|Ryan|en-GB/i.test(v.name + v.lang)) || voices.find((v) => /^en/i.test(v.lang)) || null;
}
function speakWithSystemVoice(text) {
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) u.voice = v;
  u.rate = 1.05;
  speechSynthesis.speak(u);
}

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
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 110) + 'px'; });
$('mic').addEventListener('click', () => { stopSpeaking(); window.jarvis.listen(); statusEl.textContent = 'Getting the microphone…'; });
$('t-teach').addEventListener('click', () => { stopSpeaking(); window.jarvis.teach(); });
// Dropping a file on Jarvis puts its location in the message box, ready for "watch this" or "what is this?"
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const paths = [...(e.dataTransfer?.files || [])].map((f) => window.jarvis.pathFor(f)).filter(Boolean);
  if (!paths.length) return;
  input.value = (input.value ? input.value.trimEnd() + ' ' : '') + paths.map((p) => '"' + p + '"').join(' ') + ' ';
  input.focus();
});
$('t-new').addEventListener('click', () => { window.jarvis.newChat(); showEmpty(); statusEl.textContent = 'New conversation'; });

// ---------- toggles ----------
function applySettings(s) {
  if (settings.speak && !s.speak) stopSpeaking();
  settings = s;
  for (const btn of document.querySelectorAll('.tool[data-key]')) btn.classList.toggle('on', !!s[btn.dataset.key]);
  body.classList.toggle('watching', !!s.watch && !s.paused);
  if (!busy) statusEl.textContent = s.paused ? 'Paused' : s.watch ? 'Watching your screen' : 'Standing by';
}
for (const btn of document.querySelectorAll('.tool[data-key]')) {
  btn.addEventListener('click', () => window.jarvis.setSetting(btn.dataset.key, !settings[btn.dataset.key]));
}
window.jarvis.getSettings().then(applySettings);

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
function permissionCard({ id, tool, summary, canAlways }) {
  messages.querySelector('.empty')?.remove();
  const card = document.createElement('div');
  card.className = 'permit';
  if (tool === 'hands') {
    card.innerHTML = `<div class="what">JARVIS WANTS TO USE YOUR MOUSE AND KEYBOARD</div><div class="detail"></div>
      <div class="hint">I'll tuck myself away while I work. Press Esc at any time to stop me.</div>
      <div class="row"><button class="yes" data-a="task">Allow for this task</button><button data-a="allow">Just this step</button><button data-a="deny">Deny</button></div>`;
    summary = 'First step: ' + summary;
  } else
  card.innerHTML = `<div class="what">JARVIS WANTS TO USE: ${escapeHtml(tool.toUpperCase())}</div><div class="detail"></div>
    <div class="row"><button class="yes" data-a="allow">Allow</button>${canAlways ? '<button data-a="always">Always allow</button>' : ''}<button data-a="deny">Deny</button></div>`;
  card.querySelector('.detail').textContent = summary;
  card.addEventListener('click', (e) => {
    const answer = e.target.dataset?.a;
    if (!answer) return;
    window.jarvis.permissionReply(id, answer);
    card.classList.add('done');
    card.querySelector('.what').textContent += answer === 'deny' ? ' — DENIED' : ' — ALLOWED';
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
      body.classList.toggle('busy', busy);
      $('send').textContent = busy ? '■' : '➤';
      $('send').title = busy ? 'Stop' : 'Send';
      statusEl.textContent = busy ? 'Thinking…' : settings.watch ? 'Watching your screen' : 'Standing by';
      break;
    case 'user': add('user', ev.text); break;
    case 'text': add('jarvis', null, renderMarkdown(ev.text)); speak(ev.text); break;
    case 'tool': add('note', `▸ ${ev.tool}: ${ev.summary}`); statusEl.textContent = `Using ${ev.tool}…`; break;
    case 'audio': if (settings.speak || ev.tag) { audioQueue.push({ wav: ev.wav, tag: ev.tag }); playNext(); } break;
    case 'quiet': silence(); break;
    case 'say': if (settings.speak) speakWithSystemVoice(ev.text); break;
    case 'error': add('error', ev.message); break;
    case 'note': add('note', ev.text); statusEl.textContent = ev.text; break;
    case 'detail': add('jarvis', null, renderMarkdown(ev.text)); break; // shown, not spoken
    case 'teach':
      body.classList.toggle('teaching', ev.on);
      $('t-teach').classList.toggle('on', ev.on);
      statusEl.textContent = ev.on ? 'Watching you work…' : 'Standing by';
      break;
    case 'permission': permissionCard(ev); break;
    case 'suggestion':
      add('jarvis suggestion', null, renderMarkdown(ev.text));
      $('toast-text').textContent = ev.text;
      speak(ev.text);
      clearTimeout(toastTimer);
      toastTimer = setTimeout(hideToast, 20000);
      break;
    case 'voice':
      body.classList.toggle('listening', ev.status === 'listening');
      if (ev.status === 'listening') statusEl.textContent = 'Listening…';
      else if (ev.status === 'transcribing') statusEl.textContent = 'Working out what you said…';
      else if (ev.status === 'error') { statusEl.textContent = 'Microphone unavailable'; add('note', 'Voice input: ' + ev.message); }
      else if (!busy) statusEl.textContent = 'Standing by';
      break;
  }
});
