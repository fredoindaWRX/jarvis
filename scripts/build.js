const path = require('node:path');
const fs = require('node:fs');
const {build, Platform} = require('electron-builder');
const {manifest} = require('../src/updates');
const {claudeExecutable, isWindows} = require('../src/platform');
const pkg = require('../package.json');
async function main() {
  claudeExecutable();
  const platform = {win32: Platform.WINDOWS, darwin: Platform.MAC, linux: Platform.LINUX}[process.platform];
  if (!platform) throw new Error('Build from Windows, macOS or Linux.');
  const dir = path.resolve(__dirname, '..');
  const required = ['whisper/ggml-small.en-q5_1.bin', 'piper/en_GB-alan-medium.onnx', 'piper/en_GB-alan-medium.onnx.json'];
  if (isWindows) required.push('whisper/whisper-cli.exe', 'piper/piper.exe');
  for (const file of required) if (!fs.existsSync(path.join(dir, 'vendor', file))) throw new Error(file + ' missing. Run npm run setup.');
  const unpack = process.argv.includes('--dir');
  const outputs = await build({projectDir: dir, targets: platform.createTarget(unpack ? 'dir' : undefined)});
  if (isWindows && !unpack) {
    const release = path.join(dir, pkg.build.directories.output);
    if (!outputs.some(p => p.endsWith('Raiku-Setup-' + pkg.version + '.exe'))) throw new Error('Installer missing');
    console.log(await manifest(release, pkg.version));
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
