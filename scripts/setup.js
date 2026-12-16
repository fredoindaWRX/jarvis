const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {localEngine, isWindows} = require('../src/platform');
const vendor = path.resolve(__dirname, '..', 'vendor');

async function download(name, url, sha) {
  const out = path.join(vendor, name);
  const digest = b => crypto.createHash('sha256').update(b).digest('hex');
  fs.mkdirSync(path.dirname(out), {recursive:true});
  if (fs.existsSync(out) && digest(fs.readFileSync(out)) === sha) return;
  console.log('Getting ' + name);
  const response = await fetch(url, {signal: AbortSignal.timeout(600000)});
  if (!response.ok) throw new Error(name + ' HTTP ' + response.status);
  const data = Buffer.from(await response.arrayBuffer());
  if (digest(data) !== sha) throw new Error(name + ' checksum failed');
  fs.writeFileSync(out, data);
}
async function main() {
  if (isWindows) {
    const result = spawnSync('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'get-speech.ps1')], {stdio:'inherit'});
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    return;
  }
  const name = 'en_GB-alan-medium.onnx';
  const base = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/medium/' + name;
  await download('piper/' + name, base, '0a309668932205e762801f1efc2736cd4b0120329622adf62be09e56339d3330');
  await download('piper/' + name + '.json', base + '.json', 'c0f0d124e5895c00e7c03b35dcc8287f319a6998a365b182deb5c8e752ee8c1e');
  await download('whisper/ggml-small.en-q5_1.bin','https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin','bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30');
  for (const [folder, name] of [['piper','piper'], ['whisper','whisper-cli']]) {
    if (!localEngine(path.join(vendor, folder), name)) console.warn('Install ' + name + ' locally for full voice support. See README.md.');
  }
}
main().catch(err => {console.error(err); process.exitCode = 1;});
