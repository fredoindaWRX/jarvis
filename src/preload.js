const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('jarvis', {
  send: (text) => ipcRenderer.send('chat:send', text),
  stop: () => ipcRenderer.send('chat:stop'),
  newChat: () => ipcRenderer.send('chat:new'),
  permissionReply: (id, answer, point) => ipcRenderer.send('permission:reply', id, answer, point),
  setState: (state) => ipcRenderer.send('window:state', state),
  moveTo: (x, y) => ipcRenderer.send('window:move', x, y),
  listen: () => ipcRenderer.send('voice:listen'),
  teach: () => ipcRenderer.send('teach:toggle'),
  pathFor: (file) => webUtils.getPathForFile(file),
  say: (text) => ipcRenderer.send('speech:say', text),
  reading: (tag, durationMs) => ipcRenderer.send('speech:reading', tag, durationMs),
  stopSpeech: () => ipcRenderer.send('speech:stop'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key, value) => ipcRenderer.send('settings:set', key, value),
  onEvent: (cb) => ipcRenderer.on('event', (_e, data) => cb(data)),
});
