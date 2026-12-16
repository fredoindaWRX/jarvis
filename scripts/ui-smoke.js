// Run with Electron. A separate, hidden window uses the real renderer and preload
// but no account, desktop capture, real microphone, or user profile.
const {app, BrowserWindow, ipcMain} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'raiku-ui-'));
app.setPath('userData',dir);
app.disableHardwareAcceleration();
ipcMain.handle('settings:get',()=>({watch:false, includeScreen:true, wakeWord:false, speak:false, paused:false}));
const timeout = setTimeout(()=>{ console.error('Window startup timed out'); app.exit(1); },20000);
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false, useContentSize:true, width:420,height:620,frame:false,webPreferences:{
    preload:path.resolve(__dirname,'../src/preload.js'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false
  }});
  const wc=win.webContents;
  const errors=[];
  wc.on('preload-error',(_e,_file,error)=>errors.push(error.message));
  await win.loadFile(path.resolve(__dirname,'../src/ui/index.html'));
  const run=expr=>wc.executeJavaScript(expr);
  const send=async data=>{wc.send('event',data);await run('new Promise(r=>setTimeout(r,50))');};
  await send({type:'state',state:'panel'});
  assert.equal(await run('document.title'),'Raiku');
  assert.equal(await run("document.querySelectorAll('button.tool').length"),6);
  assert.ok(await run("[...document.querySelectorAll('#panel button')].every(b=>{const r=b.getBoundingClientRect();return r.width>0&&r.right<=420&&r.bottom<=620})"));
  const sent = new Promise(resolve=>ipcMain.once('chat:send',(_,text)=>resolve(text)));
  await run("document.getElementById('input').value='Local smoke test';document.getElementById('send').click()");
  assert.equal(await sent,'Local smoke test');
  assert.equal(await run("document.querySelectorAll('.orb svg, .spark').length > 0 && [...document.querySelectorAll('.orb svg, .spark')].every(el=>getComputedStyle(el).animationName==='none')"),true);
  await send({type:'busy',busy:true});
  await send({type:'activity',text:'Checking vision adapter…'});
  assert.equal(await run("document.getElementById('status').textContent"),'Checking vision adapter…');
  assert.equal(await run("document.getElementById('messages').textContent.includes('Checking vision')"),false);
  await send({type:'permission',tool:'hands',summary:'type test text',id:1});
  const denied = new Promise(resolve=>ipcMain.once('permission:reply',(_,id,answer)=>resolve([id, answer])));
  await run("document.querySelector('[data-a=deny]').click()");
  assert.deepEqual(await denied,[1,'deny']);
  await send({type:'busy',busy:false});
  await send({type:'settings',settings:{paused:true}});
  assert.ok(await run("['mic','t-teach','t-wake'].every(id=>document.getElementById(id).disabled)"));
  assert.deepEqual(errors,[]);
  clearTimeout(timeout);
  console.log('Raiku panel and IPC smoke test passed.');
  win.destroy();
  app.quit();
}).catch(err=>{console.error(err);app.exit(1);});
