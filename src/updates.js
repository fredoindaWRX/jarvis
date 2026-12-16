const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {save} = require('./profile');

const valid = v => typeof v === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(v);
function newer(version, current) {
  if (!valid(version) || !valid(current)) return false;
  const from = current.split('.').map(Number);
  const to = version.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (from[i] !== to[i]) return to[i] > from[i];
  return false;
}
async function checksum(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function manifest(dir, version, arch = process.arch) {
  if (!valid(version)) throw new Error('Expected a release version such as 1.1.0.');
  const installer = 'Raiku-Setup-' + version + '.exe';
  const sha256 = await checksum(path.join(dir, installer));
  const info = {version, installer, sha256, arch};
  save(path.join(dir, 'version.json'), info);
  return info;
}
async function candidate(dir, current, arch = process.arch) {
  const index = path.join(dir, 'version.json');
  if (!fs.existsSync(index)) return null;
  const info = JSON.parse(await fs.promises.readFile(index, 'utf8'));
  if (!newer(info?.version, current) || info.arch !== arch) return null;
  if (info.installer !== 'Raiku-Setup-' + info.version + '.exe' || !/^[a-f0-9]{64}$/.test(info.sha256)) throw new Error('Invalid Raiku release manifest.');
  const file = path.join(dir, info.installer);
  if (!(await fs.promises.lstat(file)).isFile() || (await checksum(file)) !== info.sha256) throw new Error('The Raiku installer failed its integrity check.');
  return {file, version: info.version, sha256: info.sha256};
}
module.exports = {manifest, candidate, checksum, newer};
