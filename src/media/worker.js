// Runs in a hidden window. Uses the browser engine's own decoders to pull still frames and sound out of a video file.
const once = (el, ok, timeoutMs, what) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { cleanup(); reject(new Error('Timed out ' + what + '.')); }, timeoutMs);
  const good = () => { cleanup(); resolve(); };
  const bad = () => { cleanup(); reject(new Error('This file could not be opened as a video or sound recording.')); };
  function cleanup() { clearTimeout(timer); el.removeEventListener(ok, good); el.removeEventListener('error', bad); }
  el.addEventListener(ok, good);
  el.addEventListener('error', bad);
});

async function open(url) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.src = url;
  await once(video, 'loadedmetadata', 30000, 'opening the file');
  if (!Number.isFinite(video.duration)) { // recordings made in a browser often carry no length; seeking far past the end makes the engine work it out
    video.currentTime = 1e101;
    await once(video, 'durationchange', 30000, 'measuring the recording');
    video.currentTime = 0;
    await once(video, 'seeked', 20000, 'rewinding');
  }
  return video;
}

const jobs = {
  // { url } -> { duration, width, height }
  async info({ url }) {
    const video = await open(url);
    return { duration: video.duration, width: video.videoWidth, height: video.videoHeight };
  },

  // { url, times: [seconds], width } -> { frames: [{ time, jpeg: Uint8Array }] }
  async frames({ url, times, width }) {
    const video = await open(url);
    if (!video.videoWidth) return { frames: [] };
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(width, video.videoWidth);
    canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
    const ctx = canvas.getContext('2d');
    const frames = [];
    for (const time of times) {
      video.currentTime = Math.min(Math.max(0, time), Math.max(0, video.duration - 0.05));
      await once(video, 'seeked', 20000, 'finding a frame');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.6));
      frames.push({ time, jpeg: new Uint8Array(await blob.arrayBuffer()) });
    }
    return { frames };
  },

  // { url } -> { wav: Uint8Array }  16 kHz, mono, 16-bit: what the speech recogniser wants
  async audio({ url }) {
    const bytes = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => (xhr.response ? resolve(xhr.response) : reject(new Error('The file could not be read.')));
      xhr.onerror = () => reject(new Error('The file could not be read.'));
      xhr.send();
    });
    let decoded;
    try {
      decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
    } catch {
      return { wav: null }; // no sound track, or one this engine cannot decode
    }
    const n = decoded.length;
    const mono = new Float32Array(n);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += data[i] / decoded.numberOfChannels;
    }
    const wav = new Uint8Array(44 + n * 2);
    const view = new DataView(wav.buffer);
    const text = (at, s) => { for (let i = 0; i < s.length; i++) wav[at + i] = s.charCodeAt(i); };
    text(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, mono[i])) * 32767, true);
    return { wav };
  },
};

window.media.onJob(async (job) => {
  try {
    window.media.done(job.id, await jobs[job.kind](job));
  } catch (err) {
    window.media.done(job.id, { error: String(err && err.message ? err.message : err) });
  }
});
