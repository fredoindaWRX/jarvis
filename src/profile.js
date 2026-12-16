const path = require('node:path');
const fs = require('node:fs');

function migrate(oldDir, dest) {
  const marker = path.join(dest, '.migrated-jarvis');
  if (path.resolve(oldDir) === path.resolve(dest) || !fs.existsSync(oldDir) || fs.existsSync(marker)) return;
  fs.mkdirSync(dest, {recursive: true});
  const copy = (rel) => {
    const from = path.join(oldDir, rel), to = path.join(dest, rel);
    if (!fs.existsSync(from) || fs.existsSync(to) || !fs.lstatSync(from).isFile()) return;
    if (rel === 'settings.json') JSON.parse(fs.readFileSync(from, 'utf8'));
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  };
  copy('settings.json');
  copy('memory.md');
  const skills = path.join(oldDir, 'skills');
  if (fs.existsSync(skills) && fs.lstatSync(skills).isDirectory()) {
    const target = path.join(dest, 'skills');
    fs.mkdirSync(target, {recursive: true});
    if (!fs.lstatSync(target).isDirectory()) throw new Error('Expected a local skills folder.');
    for (const item of fs.readdirSync(skills)) if (/\.md$/i.test(item)) copy(path.join('skills', item));
  }
  fs.writeFileSync(marker, 'Imported Jarvis preferences, memory and tasks.\n', {flag: 'wx'});
}

function parseSettings(defaults, data) {
  const result = {...defaults};
  for (const key of Object.keys(defaults)) {
    if (typeof defaults[key] === 'boolean' && typeof data?.[key] === 'boolean') result[key] = data[key];
  }
  if (typeof data?.sessionId === 'string') result.sessionId = data.sessionId;
  if (Number.isFinite(data?.anchor?.right) && Number.isFinite(data?.anchor?.bottom)) result.anchor = data.anchor;
  if (Array.isArray(data?.alwaysAllow)) result.alwaysAllow = data.alwaysAllow.filter(n =>
    typeof n === 'string' && !['Bash','PowerShell','hands'].includes(n) && !n.startsWith('mcp__jarvis__'));
  return result;
}

function save(file, value) {
  const temp = file + '.new-' + process.pid;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
  fs.renameSync(temp, file);
}
module.exports = {migrate, parseSettings, save};
