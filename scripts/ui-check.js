// Dev check: drives a running Jarvis (started with --remote-debugging-port=9333) and saves screenshots.
// Usage: node scripts/ui-check.js <output folder>
const fs = require('fs');
const path = require('path');
const out = process.argv[2] || '.';

(async () => {
  const targets = await (await fetch('http://127.0.0.1:9333/json')).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) { waiting.get(d.id)(d.result); waiting.delete(d.id); } };
  const call = (method, params = {}) => new Promise((r) => { const id = ++seq; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = (expression) => call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => {
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
  };

  await shot('1-orb');
  await run(`window.jarvis.setState('panel')`);
  await sleep(600);
  await shot('2-panel-empty');
  await run(`document.getElementById('input').value = 'Say hello in five words.'; document.getElementById('send').click()`);
  await sleep(Number(process.argv[3] || 15000));
  await shot('3-panel-reply');
  const text = await run(`document.getElementById('messages').innerText + ' | status: ' + document.getElementById('status').innerText`);
  console.log(text.result.value);
  ws.close();
})().catch((e) => { console.error(e); process.exit(1); });
