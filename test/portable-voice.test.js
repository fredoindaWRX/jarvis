const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { startPortableVoice, isWake, wav } = require('../src/portable-voice');

const speech = new Float32Array(1600).fill(0.1);
const silence = new Float32Array(1600);

test('AudioWorklet preserves every sample across uneven render blocks', () => {
  let processor;
  const frames = [];
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/voice-ui/frames.js'), 'utf8'), {
    AudioWorkletProcessor: class { port = { postMessage: data => frames.push(Array.from(data)) }; },
    registerProcessor(name, Type) {
      assert.equal(name, 'raiku-frames');
      processor = new Type();
    },
  });
  const audio = Float32Array.from({ length: 3200 }, (_, i) => i / 3200);
  for (let i = 0; i < audio.length; i += 128) assert.ok(processor.process([[audio.subarray(i, i + 128)]]));
  assert.equal(frames.length, 2);
  assert.deepEqual(frames.flat(), Array.from(audio));
});

test('packaged microphone fallback uses local frames and releases the track on exit', async () => {
  let ended = false, ready, leave;
  const node = { connect() {} };
  const events = [];
  const stream = { getAudioTracks: () => [{}], getTracks: () => [{ stop: () => { ended = true; } }] };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/voice-ui/preload.js'), 'utf8'), {
    require: () => ({ ipcRenderer: { send: (event, data) => events.push([event, Array.from(data)]) } }),
    window: { addEventListener(name, fn) { if (name === 'pagehide') leave = fn; else ready = fn; } },
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    AudioContext: class {
      createMediaStreamSource() { return { connect: next => next }; }
      createScriptProcessor() { return node; }
      async resume() {}
      close() {}
    },
  });
  ready();
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 2; i++) node.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(i) } });
  assert.equal(events.length, 2);
  assert.equal(events[0][0], 'mic:frame');
  assert.equal(events[1][1].length, 1600);
  assert.equal(events[1][1][447], 0);
  assert.equal(events[1][1][448], 1);
  leave();
  assert.ok(ended);
});

function simulated(t, recognize) {
  const events = [], mics = [];
  const voice = startPortableVoice({ reply: false, onLine: line => events.push(line) }, {
    recognize,
    capture(receive, fail) {
      const mic = { receive, fail, closed: false };
      mics.push(mic);
      return () => { mic.closed = true; };
    },
  });
  t.after(() => voice.stop());
  async function utter(standby) {
    const { receive } = mics.at(-1);
    await receive(speech);
    await receive(speech);
    for (let i = 0; i < (standby ? 5 : 12); ++i) await receive(silence);
  }
  return { events, mics, voice, utter };
}

test('voice uses 16 kHz PCM mono with bounded levels', () => {
  const data = wav([new Float32Array([-1.2, 0]), new Float32Array([1.4])]);
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal(data.readUInt16LE(22), 1);
  assert.equal(data.readUInt32LE(24), 16000);
  assert.equal(data.readUInt16LE(34), 16);
  assert.equal(data.readUInt32LE(40), 6);
  assert.equal(data.readInt16LE(44), -32767);
  assert.equal(data.readInt16LE(48), 32767);
});

test('wake word is a whole utterance, including the old alias', () => {
  for (const phrase of ['Raiku!', 'hey, RYE koo', 'Hey, Raikuu.', 'Hey Jarvis']) assert.ok(isWake(phrase));
  for (const phrase of ['Hi', 'say Raiku', 'Hey Jarvis stop', '42 Raiku', '']) assert.ok(!isWake(phrase));
});

test('no initial recording, manual input closes microphone before recognition', async t => {
  const { voice, mics, events, utter } = simulated(t, async audio => {
    assert.ok(mics[0].closed);
    assert.equal(audio.length, 44 + 14 * 1600 * 2);
    return 'Hello';
  });
  voice.setWake(false);
  assert.equal(mics.length, 0);
  voice.listen();
  await utter(false);
  assert.deepEqual(events, ['LISTENING', 'TEXT:Hello']);
  assert.equal(mics.length, 1);
});

test('wake-only audio never becomes chat, then one command and back to standby', async t => {
  const replies = ['Unrelated words', 'Hey, Raiku.', 'Open the calendar'];
  const { voice, mics, events, utter } = simulated(t, async () => replies.shift());
  voice.setWake(true);
  await utter(true);
  assert.deepEqual(events, []);
  await utter(true);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(events, ['WAKE', 'LISTENING']);
  assert.ok(mics[0].closed);
  await utter(false);
  assert.deepEqual(events, ['WAKE', 'LISTENING', 'TEXT:Open the calendar']);
  assert.equal(mics.length, 3);
  voice.setWake(false);
  assert.ok(mics.every(m => m.closed));
});

test('seven silent seconds yield NONE without running Whisper', async t => {
  const { voice, mics, events } = simulated(t, () => assert.fail('unexpected recognition'));
  voice.listen();
  for (let i = 0; i < 70; i++) await mics[0].receive(silence);
  assert.deepEqual(events, ['LISTENING', 'NONE']);
  assert.ok(mics[0].closed);
});

test('pause aborts in-flight recognition, discards stale results and stop is final', async t => {
  const pending = Promise.withResolvers();
  let signal;
  const { voice, mics, events, utter } = simulated(t, (_audio, abort) => {
    signal = abort;
    return pending.promise;
  });
  voice.listen();
  const result = utter(false);
  await new Promise(resolve => setImmediate(resolve));
  voice.pause();
  assert.ok(signal.aborted);
  pending.resolve('Stale request');
  await result;
  assert.deepEqual(events, ['LISTENING']);
  voice.stop();
  voice.listen();
  voice.setWake(true);
  assert.equal(mics.length, 1);
});

test('failed microphone closes and can be retried', t => {
  const { voice, mics, events } = simulated(t, async () => '');
  voice.setWake(true);
  mics[0].fail(new Error('Microphone denied'));
  assert.deepEqual(events, ['ERROR:Microphone denied']);
  assert.ok(mics[0].closed);
  voice.listen();
  assert.equal(mics.length, 2);
  voice.pause();
  assert.ok(mics[1].closed);
});

test('missing speech model leaves the microphone closed', () => {
  const events = [];
  const voice = startPortableVoice({ whisperDir: __dirname, onLine: line => events.push(line) },
    { capture: () => assert.fail('microphone should stay off') });
  voice.listen();
  assert.match(events[0], /^ERROR:.*whisper-cli/);
  voice.stop();
});
