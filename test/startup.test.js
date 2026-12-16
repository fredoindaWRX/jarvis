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
async function boot(t, platform, configure = () => {}) {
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
    screen:{getCursorScreenPoint:()=>({x:20,y:20}),getPrimaryDisplay:()=>area,getDisplayNearestPoint:()=>({...area,id:1})},
    BrowserWindow:class extends EventEmitter {
      constructor(opts){super();window=this;this.opts=opts;this.webContents=Object.assign(new EventEmitter(),{
        setWindowOpenHandler(){}, send:(_,v)=>events.push(v)
      });}
      loadFile(file){assert.ok(fs.existsSync(file));}
      isVisible(){return true;} isDestroyed(){return false;}
      setAlwaysOnTop(){} setContentProtection(){assert.notEqual(platform,'linux');}
      getSize(){return [this.bounds.width,this.bounds.height];}
      setPosition(x,y){Object.assign(this.bounds,{x,y});}
      setBounds(b){this.bounds=b;} show(){} focus(){} blur(){} setIgnoreMouseEvents(){}
    }
  };
  const agent={chat:async arg=>{
    calls++; history.push(arg);
    if(arg.text==='local control'){
      const target={x:10,y:20,width:100,height:150,jpeg:'AA=='};
      const choice=await arg.askPermission('local:click','click',target);
      arg.testResult={choice,x:target.x,y:target.y};
      if(choice==='allow')await new Promise(resolve=>arg.abortController.signal.addEventListener('abort',resolve,{once:true}));
    }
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
  const timers = new Set();
  const interval = {};
  configure(mock);
  const fn=compileFunction(fs.readFileSync(path.join(src,'main.js'),'utf8'),
    ['require','__dirname','process','setTimeout','setInterval','clearTimeout']);
  fn(name=>mock[name]??loader(name),src,{platform,resourcesPath:root},
    cb=>{const id={cb};timers.add(id);return id;},
    cb=>{interval[cb.name]=cb;}, id=>timers.delete(id));
  await tick();
  t.after(()=>{ app.emit('will-quit'); fs.rmSync(root,{recursive:true,force:true}); });
  assert.deepEqual(dialogs,[]);
  window.emit('ready-to-show');
  window.webContents.emit('did-finish-load');
  assert.equal(window.opts.webPreferences.contextIsolation,true);
  assert.equal(window.opts.webPreferences.nodeIntegration,false);
  const pause = value => menu.find(item=>item.label?.startsWith('Pause')).click({checked:value});
  const send = (name,...args)=>ipc.emit(name,{},...args);
  return {history,login,shortcuts,window,events,pause,send,user,timers,interval,app,settings:handlers['settings:get'],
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

function syntheticDisplay(mock, counts) {
  const {electron}=mock;
  const size={width:1280,height:720};
  const display={...electron.screen.getPrimaryDisplay(),bounds:{x:0,y:0},size,id:1,scaleFactor:1};
  electron.screen.getAllDisplays=()=>[display];
  electron.screen.getDisplayNearestPoint=()=>display;
  electron.powerMonitor={getSystemIdleTime:()=>0};
  electron.desktopCapturer={async getSources(){
    counts.captures++;
    return [{display_id:'1',thumbnail:{
      getSize:()=>size, isEmpty:()=>false, resize(){return this;}, toBitmap:()=>Buffer.from([1,2,3]),
      toJPEG(){ counts.encodes++; return Buffer.from('test image'); }
    }}];
  }};
}

test('direct Local skips the unsolicited image when a fresh screenshot tool will be requested',async t=>{
  const counts={captures:0,encodes:0};
  const state=await boot(t,'win32',mock=>syntheticDisplay(mock,counts));
  state.send('settings:set','includeScreen',true);
  state.send('settings:set','preferLocal',true);
  for(const text of ['Take a screenshot','Click the search button','Take a screenshot of display 2','Start teaching','Run node --version']){
    state.send('chat:send',text);
    await tick();
    assert.equal(state.history.at(-1).imageJpeg,null);
  }
  assert.deepEqual(counts,{captures:0,encodes:0});
  state.send('chat:send',"What's on my screen?");
  await tick();
  assert.equal(state.history.at(-1).imageJpeg.toString(),'test image');
  state.send('settings:set','preferLocal',false);
  state.send('chat:send','Take a screenshot');
  await tick();
  assert.equal(state.history.at(-1).imageJpeg.toString(),'test image');
  assert.deepEqual(counts,{captures:2,encodes:2});
});

test('stopping a chat during capture prevents encoding and model work',async t=>{
  const counts={captures:0,encodes:0};
  const state=await boot(t,'linux',mock=>syntheticDisplay(mock,counts));
  state.send('settings:set','includeScreen',true);
  state.send('chat:send','What do you see?');
  state.send('chat:stop');
  await tick();
  assert.deepEqual(counts,{captures:1,encodes:0});
  assert.equal(state.history.length,0);
});

test('Teach interrupts a Watch analysis and the next tick can retry the same frame once',async t=>{
  const counts={captures:0,encodes:0};
  let calls=0, active=false, signal;
  const state=await boot(t,'linux',mock=>{
    syntheticDisplay(mock,counts);
    mock['./teach']={recorder:()=>({get active(){return active;},start(){active=true;},cancel(){active=false;}})};
    mock['./agent'].glance=async arg=>{
      if(++calls>1) return '';
      signal=arg.abortController.signal;
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return 'Stale suggestion';
    };
  });
  state.send('settings:set','watch',true);
  const pending=state.interval.watchTick();
  await tick();
  state.send('teach:toggle');
  assert.equal(signal.aborted,true);
  await pending;
  await state.interval.watchTick();
  assert.equal(counts.captures,1);
  assert.equal(state.events.some(e=>e.type==='suggestion'),false);
  state.pause(true);
  state.pause(false);
  await state.interval.watchTick();
  await state.interval.watchTick();
  assert.equal(calls,2);
  assert.deepEqual(counts,{captures:3,encodes:2});
});

test('Watch yields while listening or setting up the model',async t=>{
  const counts={captures:0,encodes:0};
  let voice;
  const state=await boot(t,'linux',mock=>{
    syntheticDisplay(mock,counts);
    mock['./portable-voice']={startPortableVoice({onLine}){voice=onLine;return {setWake(){},stop(){}};}};
    mock.electron.dialog.showMessageBox=async()=>({response:0});
    mock['./local4b']={
      findRuntime:()=>null,
      setup:({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    };
    mock['./agent'].glance=async()=>'';
  });
  state.send('settings:set','watch',true);
  voice('LISTENING');
  await state.interval.watchTick();
  voice('NONE');
  const toggle=state.menu.find(i=>i.label==='Set up local 4B').click;
  const setup=toggle();
  await tick();
  await state.interval.watchTick();
  assert.equal(counts.captures,0);
  await toggle();
  await setup;
  await state.interval.watchTick();
  assert.equal(counts.captures,1);
});

test('dragging coalesces profile writes and flushes the final position on settings changes and exit',async t=>{
  const saves=[];
  const state=await boot(t,'linux',mock=>{
    mock['./profile']={...loader('./profile'),save:(_,s)=>saves.push({...s.anchor})};
  });
  for(let i=0;i<120;i++)state.send('window:move',i,i+1);
  assert.equal(saves.length,0);
  assert.equal(state.window.bounds.x,119);
  assert.equal(state.timers.size,1);
  for(const timer of state.timers)timer.cb();
  assert.deepEqual(saves,[{right:215,bottom:216}]);
  state.send('window:move',20,30);
  state.send('settings:set','watch',true);
  assert.equal(state.timers.size,0);
  state.send('window:move',50,60);
  state.app.quit();
  assert.equal(state.timers.size,0);
  assert.deepEqual(saves.slice(1),[{right:116,bottom:126},{right:146,bottom:156}]);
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

test('Local switch and individual adjusted approvals pass through IPC with the Escape stop enabled',async t=>{
  const state=await boot(t,'win32');
  state.send('settings:set','preferLocal',true);
  assert.equal(state.settings().preferLocal,true);
  for(const [answer,point,expected] of [['always',undefined,'deny'],['task',undefined,'deny'],['allow',{x:-1,y:3},'deny'],['allow',{x:40,y:39},'allow']]){
    state.send('chat:send','local control');
    const ev=state.events.filter(e=>e.type==='permission').at(-1);
    assert.equal(ev.canAlways,false);
    state.send('permission:reply',ev.id,answer,point);
    await tick();
    const last=state.history.at(-1);
    assert.equal(last.preferLocal,true);
    assert.equal(last.testResult.choice,expected);
    if(expected==='allow'){
      assert.deepEqual(last.testResult,{choice:expected,x:40,y:39});
      state.shortcuts.Escape();
      await tick();
    }
    assert.equal(state.shortcuts.Escape,undefined);
    assert.deepEqual(state.settings().alwaysAllow,[]);
  }
});
