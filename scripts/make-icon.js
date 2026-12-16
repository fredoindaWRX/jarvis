// Renders the app icon (build/icon.png and src/ui/icon.png) from the orb artwork. Run: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const html = `<body style="margin:0;background:transparent"><svg width="512" height="512" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<defs><radialGradient id="g"><stop offset="0" stop-color="#0c2a40"/><stop offset="1" stop-color="#040a12"/></radialGradient></defs>
<circle cx="50" cy="50" r="49" fill="url(#g)"/>
<g fill="none" stroke="#5fd8ff">
<circle cx="50" cy="50" r="46" stroke-width="1.2" opacity=".6"/>
<circle cx="50" cy="50" r="40" stroke-width="3" stroke-dasharray="3 5" opacity=".8"/>
<circle cx="50" cy="50" r="33" stroke-width="3.5" stroke-dasharray="60 30 20 98" stroke-linecap="round"/>
<circle cx="50" cy="50" r="26" stroke-width="2" stroke-dasharray="40 123" transform="rotate(140 50 50)"/>
<circle cx="50" cy="50" r="15" stroke-width="1.2" fill="rgba(95,216,255,.2)"/>
</g><circle cx="50" cy="50" r="6" fill="#eafaff"/></svg></body>`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 400));
  const png = (await win.webContents.capturePage()).resize({ width: 512, height: 512 }).toPNG();
  const root = path.join(__dirname, '..');
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), png);
  fs.writeFileSync(path.join(root, 'src', 'ui', 'icon.png'), png);
  app.quit();
});
