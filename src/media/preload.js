const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('media', {
  onJob: (cb) => ipcRenderer.on('media:job', (_e, job) => cb(job)),
  done: (id, result) => ipcRenderer.send('media:done', id, result),
});
