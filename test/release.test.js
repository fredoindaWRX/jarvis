const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {migrate, parseSettings, save} = require('../src/profile');
const {newer, manifest, candidate} = require('../src/updates');
const {sdkTarget, claudeExecutable, displayMapping, localEngine} = require('../src/platform');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raiku-test-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}
test('first launch brings only preferences, memory and typed task documents across', t => {
  const root = fixture(t), old = path.join(root,'Jarvis'), dir = path.join(root,'Raiku');
  fs.mkdirSync(path.join(old,'skills'),{recursive:true});
  save(path.join(old,'settings.json'),{watch:false,anchor:{right:220,bottom:340}});
  fs.writeFileSync(path.join(old,'memory.md'),'Old profile');
  fs.writeFileSync(path.join(old,'heard.wav'),'private');
  fs.writeFileSync(path.join(old,'skills','work.md'),'# Work');
  fs.writeFileSync(path.join(old,'skills','other.wav'),'private');
  migrate(old,dir);
  assert.equal(fs.readFileSync(path.join(dir,'memory.md'),'utf8'),'Old profile');
  assert.equal(fs.readFileSync(path.join(old,'memory.md'),'utf8'),'Old profile');
  assert.deepEqual(fs.readdirSync(path.join(dir,'skills')),['work.md']);
  assert.ok(!fs.existsSync(path.join(dir,'heard.wav')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'settings.json'))).anchor.bottom,340);
  fs.unlinkSync(path.join(dir,'skills','work.md'));
  migrate(old,dir);
  assert.deepEqual(fs.readdirSync(path.join(dir,'skills')),[]);
});
test('interrupted first run never overwrites newer profile files',t=>{
  const root=fixture(t), old=path.join(root,'Jarvis'), dir=path.join(root,'Raiku');
  for (const folder of [old,dir]) {
    fs.mkdirSync(path.join(folder,'skills'),{recursive:true});
    fs.writeFileSync(path.join(folder,'skills','a.md'),folder);
    fs.writeFileSync(path.join(folder,'memory.md'),folder);
  }
  save(path.join(old,'settings.json'),{paused:true});
  migrate(old,dir);
  assert.equal(fs.readFileSync(path.join(dir,'memory.md'),'utf8'),dir);
  assert.equal(fs.readFileSync(path.join(dir,'skills','a.md'),'utf8'),dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'settings.json'))).paused,true);
});
test('preserve valid preferences without carrying forward blanket desktop or shell control',()=>{
  const current = parseSettings({watch:false, wakeWord:true, anchor:null}, {watch:'yes',wakeWord:false,anchor:{},alwaysAllow:['Bash','PowerShell','Edit','hands','mcp__jarvis__click',42]});
  assert.deepEqual(current,{watch:false,wakeWord:false,anchor:null,alwaysAllow:['Edit']});
});
test('release versions are compared numerically and strictly',()=>{
  assert.ok(newer('1.1.0','1.0.6'));
  assert.ok(newer('1.10.0','1.9.9'));
  for (const version of ['1.0.6','0.9.0', '1.0.9-beta', '1.3', '1.1.0.exe', null]) assert.ok(!newer(version,'1.0.6'));
});
test('new release has a verified local installer and can be read by legacy Jarvis', async t=>{
  const dir=fixture(t);
  assert.equal(await candidate(dir,'1.0.6'),null);
  const file=path.join(dir,'Raiku-Setup-1.1.0.exe');
  fs.writeFileSync(file,'sample installer');
  const info=await manifest(dir,'1.1.0','x64');
  assert.equal(info.installer,path.basename(file));
  assert.equal((await candidate(dir,'1.0.6','x64')).file,file);
  assert.equal(await candidate(dir,'1.0.6','arm64'),null);
  assert.equal(await candidate(dir,'1.1.0','x64'),null);
  fs.appendFileSync(file,'changed');
  await assert.rejects(candidate(dir,'1.0.6','x64'),/integrity/);
  save(path.join(dir,'version.json'),{...info,installer:'../changed.exe'});
  await assert.rejects(candidate(dir,'1.0.6','x64'),/manifest/);
});
test('correct Claude CLI for Windows, Apple Silicon, Intel Mac, and Linux',()=>{
  const lock = require('../package-lock.json');
  for (const os of ['win32','darwin','linux']) {
    for (const arch of ['x64','arm64']) {
      const {name,binary}=sdkTarget(os,arch);
      assert.ok(lock.packages['node_modules/'+name]);
      assert.equal(binary,os==='win32'?'claude.exe':'claude');
    }
  }
  assert.match(sdkTarget('linux','x64',true).name, /musl$/);
  assert.ok(fs.existsSync(claudeExecutable()));
});
test('Windows requires a bundled local engine, and native builds prefer their own binary',t=>{
  const root=fixture(t);
  assert.equal(localEngine(root,'whisper-cli','win32'),null);
  for (const file of ['whisper-cli.exe','whisper-cli']) fs.writeFileSync(path.join(root,file),'sample');
  assert.equal(localEngine(root,'whisper-cli','win32'),path.join(root,'whisper-cli.exe'));
  for (const os of ['darwin','linux']) assert.equal(localEngine(root,'whisper-cli',os),path.join(root,'whisper-cli'));
});
test('coordinate mapping works with negative monitor origins, differing scale and rounded heights',()=>{
  const display = {bounds:{x:-1920,y:0},size:{width:1920,height:1080}};
  const thumb = {getSize:()=>({width:1280,height:722})};
  const screen = {dipToScreenPoint:({x,y})=>({x:x*1.5,y:y*1.5}),screenToDipPoint:({x,y})=>({x:x/1.5,y:y/1.5})};
  for(const os of ['win32','linux','darwin']){
    const m=displayMapping(screen,display,thumb,os);
    const point=m.toScreen(640,361);
    assert.deepEqual(point,os==='darwin'?{x:-960,y:540}:{x:-1440,y:810});
    assert.deepEqual(m.toImage(point.x,point.y),{x:640,y:361});
  }
});
test('native package targets and upgrade identity',()=>{
  const pkg = require('../package.json');
  assert.equal(pkg.productName,'Raiku');
  assert.equal(pkg.build.appId,'com.inventions.jarvis');
  assert.equal(pkg.version,require('../package-lock.json').version);
  assert.equal(pkg.build.win.target,'nsis');
  assert.ok(pkg.build.linux.target.includes('AppImage'));
  assert.ok(pkg.build.mac.target.includes('dmg'));
  assert.ok(pkg.build.mac.extendInfo.NSMicrophoneUsageDescription);
});
