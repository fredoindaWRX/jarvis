const test = require('node:test');
const assert = require('node:assert/strict');
const {compileFunction} = require('node:vm');
const {EventEmitter} = require('node:events');
const {createRequire} = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const tick = () => new Promise(resolve => setImmediate(resolve));
const src = process.env.RAIKU_TEST_SRC || path.join(__dirname,'..','src');
const loader = createRequire(path.join(src,'main.js'));

// Exercise startup, preferences, chat and pause with no desktop, internet, or account.
async function boot(t, platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'raiku-start-'));
  const user = path.join(root,'Raiku');
  const old = path.join(root,'Jarvis');
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old,'memory.md'),'# Test only');
  fs.writeFileSync(path.join(old,'settings.json'),JSON.stringify({wakeWord:false,speak:false,includeScreen:false,watch:false}));
  const ipc = new EventEmitter();
  const handlers = {};
  ipc.handle = (name, fn) => { handlers[name]=fn; };
  const app = new EventEmitter();
  const history = [], dialogs = [], shortcuts = {}, login = [], events = [];
  let window, menu, calls=0, portable=0, stopped=0, ownHands=0, stopHands=0;
  Object.assign(app,{
    getPath: name=>name==='userData'?user:root,
    getVersion:()=> '1.1.0',
    isPackaged:true, requestSingleInstanceLock:()=>true,
    setLoginItemSettings: arg=>login.push(arg),
    whenReady:()=> Promise.resolve(),quit:()=>app.emit('will-quit'),
  });
  const area={workArea:{x:0,y:0,width:1920,height:1080}};
  const electron={
    app, ipcMain:ipc,
    globalShortcut:{register:(key,fn)=>{shortcuts[key]=fn;return true;},unregister:key=>delete shortcuts[key],unregisterAll(){}},
    dialog:{showErrorBox:(...args)=>dialogs.push(args)},
    nativeImage:{createFromPath:()=>({resize(){return this;}})},
    Menu:{buildFromTemplate:x=>x},
    Tray: class extends EventEmitter {setToolTip(){} setContextMenu(value){menu=value;}},
    screen:{getPrimaryDisplay:()=>area,getDisplayNearestPoint:()=>area},
    BrowserWindow:class extends EventEmitter {
      constructor(opts){super();window=this;this.opts=opts;this.webContents=Object.assign(new EventEmitter(),{
        setWindowOpenHandler(){}, send:(_,v)=>events.push(v)
      });}
      loadFile(file){assert.ok(fs.existsSync(file));}
      isVisible(){return true;} isDestroyed(){return false;}
      setAlwaysOnTop(){} setContentProtection(){assert.notEqual(platform,'linux');}
      setBounds(b){this.bounds=b;} show(){} focus(){} blur(){} setIgnoreMouseEvents(){}
    }
  };
  const agent={chat:async arg=>{
    calls++; history.push(arg);
    if(arg.text==='demo'){
      const decision=await arg.askPermission('hands','test only');
      if(decision==='task') {
        ownHands++;
        await new Promise(resolve=>arg.abortController.signal.addEventListener('abort',resolve,{once:true}));
      }
    }
    if(arg.text==='retry') throw new Error('Transport failed');
    if(arg.text==='resume' && arg.sessionId) throw new Error('Session not found');
    arg.emit({type:'session',sessionId:'sample-session'});
  }};
  const mock={
    electron, './agent':agent,'./tools':{build:()=>()=>[]},'./hands':{stop(){stopHands++;}},
    './platform':{...loader('./platform'),isWindows:platform==='win32',osLabel:platform},
    './portable-voice':{startPortableVoice(){portable++;return {listen(){},setWake(){},stop(){stopped++;}};}},
    'http':{createServer:()=>({on(){},listen(){}})},
    'child_process':{spawn(){throw Error('Unexpected external process');}},
  };
  const fn=compileFunction(fs.readFileSync(path.join(src,'main.js'),'utf8'),
    ['require','__dirname','process','setTimeout','setInterval']);
  fn(name=>mock[name]??loader(name),src,{platform,resourcesPath:root},()=>0,()=>0);
  await tick();
  t.after(()=>{ app.emit('will-quit'); fs.rmSync(root,{recursive:true,force:true}); });
  assert.deepEqual(dialogs,[]);
  window.emit('ready-to-show');
  window.webContents.emit('did-finish-load');
  assert.equal(window.opts.webPreferences.contextIsolation,true);
  assert.equal(window.opts.webPreferences.nodeIntegration,false);
  const pause = value => menu.find(item=>item.label?.startsWith('Pause')).click({checked:value});
  const send = (name,...args)=>ipc.emit(name,{},...args);
  return {history,login,shortcuts,window,events,pause,send,user,settings:handlers['settings:get'],
     counts:()=>({portable,stopped,calls,ownHands,stopHands}),menu};
}

for(const platform of ['win32','darwin','linux']) {
  test(platform + ' starts, switches panel, migrates, and pauses without launching a live microphone', async t=>{
    const state = await boot(t,platform);
    const {user,window,shortcuts,counts,pause,send}=state;
    assert.equal(fs.readFileSync(path.join(user,'memory.md'),'utf8'),'# Test only');
    assert.equal(state.settings().version,'1.1.0');
    assert.equal(window.bounds.width,96);
    shortcuts['Alt+J']();
    assert.equal(window.bounds.width,420);
    assert.equal(window.bounds.height,620);
    assert.equal(state.login.length,platform==='win32'?2:platform==='linux'?0:1);
    assert.equal(counts().portable,platform==='win32'?0:1);
    assert.equal(state.menu.some(i=>i.label==='Check for local updates'),platform==='win32');
    pause(true);
    send('voice:listen');
    send('teach:toggle');
    assert.ok(!state.events.some(e=>e.type==='teach'&&e.on));
    assert.equal(counts().stopped,platform==='win32'?0:1);
    send('chat:send','hello');
    await tick();
    assert.equal(state.history[0].imageJpeg,null);
    pause(false);
    assert.equal(state.settings().paused,false);
    assert.equal(state.settings().sessionId,'sample-session');
  });
}

test('a stopped handoff cannot leave Esc registered or start the next task with control', async t=>{
  const state = await boot(t,'win32');
  state.send('chat:send','demo');
  const request=state.events.find(e=>e.type==='permission');
  assert.ok(request);
  assert.equal(state.counts().ownHands,0);
  state.send('permission:reply',request.id,'task');
  await tick();
  assert.equal(state.counts().ownHands,1);
  state.shortcuts.Escape();
  await tick();
  assert.ok(!state.shortcuts.Escape);
  assert.ok(state.counts().stopHands>=1);
  state.send('chat:send','demo');
  const next=state.events.filter(e=>e.type==='permission').at(-1);
  assert.notEqual(request.id,next.id);
  state.send('permission:reply',next.id,'always');
  await tick();
  assert.equal(state.counts().ownHands,1);
  assert.equal(state.settings().alwaysAllow.length,0);
});

test('transport failures do not replay the task, but missing sessions resume with fresh context',async t=>{
  const state=await boot(t,'darwin');
  for(const input of ['hello','retry','resume']){state.send('chat:send',input);await tick();}
  assert.deepEqual(state.history.map(t=>[t.text,t.sessionId]),[
    ['hello',null],['retry','sample-session'],['resume','sample-session'],['resume',null]
  ]);
});

test('the bolt exposes the local model menu without overriding editing or text selection', async t => {
  const {menu,window} = await boot(t,'win32');
  assert.ok(menu.find(item=>item.label==='Set up local 4B'));
  const calls = [];
  menu.popup = options => calls.push(options.window);
  for(const params of [{isEditable:true},{selectionText:'existing selection'},{}])
    window.webContents.emit('context-menu',{},params);
  assert.deepEqual(calls,[window]);
});
