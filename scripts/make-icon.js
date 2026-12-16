// Renders the app icon (build/icon.png and src/ui/icon.png) from the lightning bolt artwork. Run: npm run icon
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const html = `<body style="margin:0;background:transparent"><svg width="512" height="512" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g stroke-linejoin="round"><polygon points="61,5 20,56 45,56 35,95 80,41 54,41 70,5" fill="#04121c" stroke="#04121c" stroke-width="9"/>
<polygon points="61,5 20,56 45,56 35,95 80,41 54,41 70,5" fill="#5fd8ff" stroke="#5fd8ff" stroke-width="2"/></g>
<polygon points="61,5 20,56 45,56 52,41 54,41 61,5" fill="#eafaff" opacity=".75"/></svg></body>`;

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
