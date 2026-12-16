const { ipcRenderer } = require('electron');

async function start() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false,
  });
  const context = new AudioContext({ sampleRate: 16000 });
  const source = context.createMediaStreamSource(stream);
  stream.getAudioTracks()[0].onended = () => ipcRenderer.send('mic:error', 'The microphone was disconnected.');
  window.addEventListener('pagehide', () => {
    stream.getTracks().forEach(track => track.stop());
    context.close();
  });
  const send = frame => ipcRenderer.send('mic:frame', frame);
  let node;
  try {
    await context.audioWorklet.addModule(new URL('frames.js', location.href).href);
    node = new AudioWorkletNode(context, 'raiku-frames');
    node.port.onmessage = ({ data }) => send(data);
    node.onprocessorerror = () => ipcRenderer.send('mic:error', 'The microphone could not process audio.');
  } catch {
    // Some packaged file:// origins cannot import an AudioWorklet module.
    node = context.createScriptProcessor(2048, 1, 1);
    const frame = new Float32Array(1600);
    let offset = 0;
    node.onaudioprocess = event => {
      for (const sample of event.inputBuffer.getChannelData(0)) {
        frame[offset++] = sample;
        if (offset === frame.length) { send(frame); offset = 0; }
      }
    };
  }
  source.connect(node).connect(context.destination); // only silence on the speaker output
  await context.resume();
}

window.addEventListener('DOMContentLoaded', () => {
  start().catch(err => ipcRenderer.send('mic:error', err.name === 'NotAllowedError'
    ? 'Allow microphone access in system settings to use voice input.'
    : 'Could not start the microphone. ' + err.message));
});
