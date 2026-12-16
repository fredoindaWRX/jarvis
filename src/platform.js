const fs = require('node:fs');
const path = require('node:path');

const isWindows = process.platform === 'win32';
const osLabel = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;

function sdkTarget(platform = process.platform, arch = process.arch, musl = false) {
  if (!['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('Unsupported Claude platform: ' + platform + '-' + arch);
  return {
    name: '@anthropic-ai/claude-agent-sdk-' + platform + '-' + arch + (platform === 'linux' && musl ? '-musl' : ''),
    binary: platform === 'win32' ? 'claude.exe' : 'claude'
  };
}
function claudeExecutable() {
  const musl = process.platform === 'linux' && process.report && !process.report.getReport().header.glibcVersionRuntime;
  const {name, binary} = sdkTarget(process.platform, process.arch, musl);
  const dir = path.dirname(require.resolve(name + '/package.json'));
  const exe = path.join(dir, binary).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  if (!fs.existsSync(exe)) throw new Error('Claude executable missing. Reinstall Raiku for ' + osLabel + ' ' + process.arch + '.');
  return exe;
}

function localEngine(dir, name, platform = process.platform) {
  const file = path.join(dir, name + (platform === 'win32' ? '.exe' : ''));
  if (fs.existsSync(file)) return file;
  if (platform === 'win32') return null;
  const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  for (const base of dirs) {
    if (!path.isAbsolute(base)) continue;
    const candidate = path.join(base, name);
    try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch {}
  }
  return null;
}

function displayMapping(screen, display, thumbnail, platform = process.platform) {
  const {width, height} = thumbnail.getSize();
  const {x, y} = display.bounds;
  const kx = width / display.size.width, ky = height / display.size.height;
  const toScreen = (u, v) => {
    const pt = {x: x + Math.min(display.size.width - 1, Math.round(u / kx)), y: y + Math.min(display.size.height - 1, Math.round(v / ky))};
    return platform !== 'darwin' && screen.dipToScreenPoint ? screen.dipToScreenPoint(pt) : pt;
  };
  const toImage = (sx, sy) => {
    const p = asDip(screen, sx, sy, platform);
    return {x: (p.x - x) * kx, y: (p.y - y) * ky};
  };
  return {toScreen, toImage};
}
function asDip(screen, x, y, platform = process.platform) {
  return platform !== 'darwin' && screen.screenToDipPoint ? screen.screenToDipPoint({x,y}) : {x,y};
}
module.exports = {isWindows, osLabel, sdkTarget, claudeExecutable, localEngine, displayMapping, asDip};
