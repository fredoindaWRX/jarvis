// Carries messages between the page and Jarvis. Pages are not allowed to reach this PC's own
// address themselves; the extension is, and only at Jarvis's port.
const JARVIS = 'http://127.0.0.1:47821';
const ROUTES = { poll: ['GET', '/poll'], read: ['POST', '/read'], stop: ['POST', '/stop'] };

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  const route = ROUTES[message && message.to];
  if (!route) return false;
  const [method, path] = route;
  const headers = { 'X-Jarvis': '1' };
  if (method === 'POST') headers['Content-Type'] = 'application/json';
  fetch(JARVIS + path, { method, headers, body: method === 'POST' ? JSON.stringify(message.body || {}) : undefined })
    .then((res) => res.json())
    .then((data) => respond({ data }), () => respond({ data: null })); // null: Jarvis is not running
  return true; // the answer comes later
});

// The toolbar button starts reading from what is on screen, or stops it.
if (chrome.action) {
  chrome.action.onClicked.addListener((tab) => {
    if (tab.id != null) chrome.tabs.sendMessage(tab.id, { toggle: true }).catch(() => {});
  });
}
