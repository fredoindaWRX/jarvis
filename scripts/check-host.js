// Check the current host without opening a microphone or controlling the desktop.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {isWindows, osLabel, localEngine, claudeExecutable} = require('../src/platform');
const problems = [];
function check(label, fn) {
  try {
    if (!fn()) throw Error('unavailable');
    console.log('OK  ' + label);
  } catch (e) {
    problems.push(label);
    console.error('Missing  ' + label + ' (' + e.message + ')');
  }
}
const vendor = path.resolve(__dirname,'..','vendor');
console.log('Raiku on ' + osLabel + ' ' + process.arch);
check('Native Claude CLI',()=>fs.statSync(claudeExecutable()).size > 0);
check('Local Electron',()=>fs.existsSync(require('electron')));
if(isWindows) {
  check('Windows helper scripts',()=>['hands.ps1','voice.ps1'].every(file=>fs.existsSync(path.join(__dirname,'../src',file))));
} else {
  check('Desktop control binary',()=> {
    if (process.platform === 'linux' && process.arch !== 'x64') return false;
    const folder=path.dirname(require.resolve('@nut-tree-fork/libnut-'+process.platform));
    return fs.existsSync(path.join(folder,'build','Release','libnut.node'));
  });
  check('Click markers',()=>fs.existsSync(path.join(path.dirname(require.resolve('uiohook-napi/package.json')),'prebuilds',process.platform+'-'+process.arch,'uiohook-napi.node')));
  if (process.platform==='linux' && (!process.env.DISPLAY || process.env.XDG_SESSION_TYPE==='wayland' || process.env.WAYLAND_DISPLAY))
    console.warn('Desktop input requires an X11 session. Chat is still available.');
}
for(const [folder,name] of [['whisper','whisper-cli'],['piper','piper']]) {
  check(name,()=>localEngine(path.join(vendor,folder),name));
}
for(const [name,sha] of [
 ['whisper/ggml-small.en-q5_1.bin','bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30'],
 ['piper/en_GB-alan-medium.onnx','0a309668932205e762801f1efc2736cd4b0120329622adf62be09e56339d3330'],
 ['piper/en_GB-alan-medium.onnx.json','c0f0d124e5895c00e7c03b35dcc8287f319a6998a365b182deb5c8e752ee8c1e']
]) check(name,()=>crypto.createHash('sha256').update(fs.readFileSync(path.join(vendor,name))).digest('hex')===sha);
if(problems.length) process.exitCode=1;
