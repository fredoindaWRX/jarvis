// Jarvis Reader, the part that lives in the page.
// It gives Jarvis the sentences of the page, then highlights the sentence and word he is speaking and scrolls along.
// Jarvis reports which sentence is sounding and how long its sound lasts; the word inside it is estimated from that.
(() => {
  if (window.top !== window || !window.CSS || !CSS.highlights || typeof Highlight !== 'function') return;

  const NOT_CONTENT = 'script,style,noscript,template,nav,aside,button,select,textarea,input,svg,[aria-hidden="true"],[hidden]';
  const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,dt,dd,figcaption,pre,summary,label';
  const MAX_SENTENCES = 1500;

  let session = null; // { id, sentences: [{ text, range, words: [{ range, until }], block }] } while Jarvis reads this page
  let now = null; // the latest report from Jarvis: { id, index, startedAt, durationMs }
  let shownSentence = -1;
  let shownWord = -1;

  function ask(to, body) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ to, body }, (answer) => { void chrome.runtime.lastError; resolve(answer ? answer.data : null); });
      } catch { resolve(null); } // the extension was reloaded; this page needs a reload too
    });
  }

  // ---------- finding the text ----------
  function readable(el, cache) {
    if (cache.has(el)) return cache.get(el);
    let ok = !el.closest(NOT_CONTENT);
    if (ok) { // page banners and footers are skipped; a header inside the article is part of it
      const edge = el.closest('header,footer');
      if (edge && !edge.closest('main,article')) ok = false;
    }
    if (ok && el.checkVisibility) ok = el.checkVisibility({ checkVisibilityCSS: true });
    cache.set(el, ok);
    return ok;
  }
  function blockOf(el) {
    const named = el.closest(BLOCKS);
    if (named) return named;
    while (el.parentElement && el !== document.body && getComputedStyle(el).display.startsWith('inline')) el = el.parentElement;
    return el;
  }
  // The page as a list of blocks (paragraph, list item, heading, table cell), each with its text
  // and where every piece of that text sits in the page.
  function blocksOfPage() {
    const root = document.querySelector('main') || document.querySelector('article') || document.querySelector('[role="main"]') || document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    const cache = new Map();
    const blocks = [];
    let current = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'BR' && current) current.text += '\n';
        continue;
      }
      const parent = node.parentElement;
      if (!parent || !readable(parent, cache)) continue;
      const el = blockOf(parent);
      if (!current || current.el !== el) {
        if (!node.nodeValue.trim()) continue;
        current = { el, text: '', pieces: [] };
        blocks.push(current);
      }
      current.pieces.push({ node, start: current.text.length });
      current.text += node.nodeValue;
    }
    return blocks;
  }
  function rangeIn(block, start, end) {
    const at = (offset, isEnd) => {
      for (let i = block.pieces.length - 1; i >= 0; i--) {
        const piece = block.pieces[i];
        const inside = isEnd ? offset > piece.start : offset >= piece.start;
        if (inside) return [piece.node, Math.min(offset - piece.start, piece.node.nodeValue.length)];
      }
      return [block.pieces[0].node, 0];
    };
    const range = document.createRange();
    range.setStart(...at(start, false));
    range.setEnd(...at(end, true));
    return range;
  }
  function sentencesOf(block) {
    const out = [];
    const text = block.text;
    const ends = /[.!?…]+["'”’)\]]*(?=\s|$)|\n+/g; // a full stop inside "Claude.ai" or "3.5" does not end a sentence
    let from = 0;
    const add = (to) => {
      const words = [];
      const finder = /\S+/g;
      finder.lastIndex = from;
      for (let m; (m = finder.exec(text)) && m.index < to;) words.push({ start: m.index, end: Math.min(to, m.index + m[0].length), text: m[0] });
      from = to;
      const spoken = words.map((w) => w.text).join(' ');
      if (!/[\p{L}\p{N}]/u.test(spoken)) return;
      // How long each word takes is guessed from its length, with a pause after punctuation.
      let total = 0;
      for (const w of words) { w.weight = w.text.length + 1 + (/[,;:]$/.test(w.text) ? 3 : 0) + (/[.!?…]["'”’)\]]*$/.test(w.text) ? 4 : 0); total += w.weight; }
      let sum = 0;
      out.push({
        text: spoken,
        block: block.el,
        range: rangeIn(block, words[0].start, words[words.length - 1].end),
        words: words.map((w) => { sum += w.weight; return { range: rangeIn(block, w.start, w.end), until: sum / total }; }),
      });
    };
    for (let m; (m = ends.exec(text));) add(m.index + m[0].length);
    if (from < text.length) add(text.length);
    return out;
  }
  // Where to begin: at the selected text if there is any, else at the first thing on screen, else ('top') at the start.
  function collect(from) {
    const blocks = blocksOfPage();
    let first = 0;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount) {
      const start = selection.getRangeAt(0).startContainer;
      const i = blocks.findIndex((b) => b.el.contains(start));
      if (i >= 0) first = i;
      selection.removeAllRanges();
    } else if (from !== 'top') {
      const i = blocks.findIndex((b) => b.el.getBoundingClientRect().bottom > 90);
      if (i >= 0) first = i;
    }
    const sentences = [];
    for (let i = first; i < blocks.length && sentences.length < MAX_SENTENCES; i++) sentences.push(...sentencesOf(blocks[i]));
    return sentences.slice(0, MAX_SENTENCES);
  }

  // ---------- reading ----------
  async function start(from) {
    end();
    const sentences = collect(from);
    const answer = await ask('read', { sentences: sentences.map((s) => s.text), title: document.title });
    if (answer && answer.ok) session = { id: answer.id, sentences };
    requestAnimationFrame(frame);
  }
  function end() {
    session = null;
    now = null;
    shownSentence = shownWord = -1;
    CSS.highlights.delete('jarvis-sentence');
    CSS.highlights.delete('jarvis-word');
  }
  function scrollerOf(el) {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const overflow = getComputedStyle(p).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && p.scrollHeight > p.clientHeight + 4) return p;
    }
    return window;
  }
  // Keep the sentence being read in the upper-middle of the screen.
  function keepInView(sentence) {
    const box = sentence.range.getBoundingClientRect();
    if (!box.height && !box.width) return;
    if (box.top > innerHeight * 0.15 && box.bottom < innerHeight * 0.7) return;
    scrollerOf(sentence.block).scrollBy({ top: box.top - innerHeight * 0.35, behavior: 'smooth' });
  }
  function frame() {
    if (!session) return;
    if (now && now.id === session.id && now.index >= 0 && now.index < session.sentences.length) {
      const sentence = session.sentences[now.index];
      if (now.index !== shownSentence) {
        shownSentence = now.index;
        shownWord = -1;
        CSS.highlights.set('jarvis-sentence', new Highlight(sentence.range));
        keepInView(sentence);
      }
      const spokenFor = Date.now() - now.startedAt;
      const speechLength = Math.max(200, now.durationMs - 250); // the sound ends with a short silence
      const part = Math.min(0.999, Math.max(0, spokenFor / speechLength));
      const word = sentence.words.findIndex((w) => part < w.until);
      if (word >= 0 && word !== shownWord) {
        shownWord = word;
        const mark = new Highlight(sentence.words[word].range);
        mark.priority = 1; // drawn over the sentence colour
        CSS.highlights.set('jarvis-word', mark);
      }
    }
    requestAnimationFrame(frame);
  }

  // ---------- staying in touch with Jarvis ----------
  async function tick() {
    let wait = 1000;
    if (document.visibilityState === 'visible') {
      const answer = await ask('poll');
      if (!answer) wait = 4000; // Jarvis is not running
      else {
        if (answer.want) await start(answer.want.from);
        else if (session) {
          if (answer.reading && answer.reading.id === session.id) now = answer.reading;
          else end(); // finished, stopped, or he is reading something else
        }
        if (session) wait = 150;
      }
    }
    setTimeout(tick, wait);
  }
  tick();

  chrome.runtime.onMessage.addListener((message) => { // the toolbar button
    if (!message || !message.toggle) return;
    if (session) { ask('stop'); end(); } else start('visible');
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && session) { ask('stop'); end(); }
  });
})();
