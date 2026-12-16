class Frames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(1600);
    this.index = 0;
  }
  process(inputs) {
    const samples = inputs[0][0];
    if (!samples) return true;
    for (const s of samples) {
      this.frame[this.index++] = s;
      if (this.index === this.frame.length) {
        this.port.postMessage(this.frame);
        this.index = 0;
      }
    }
    return true;
  }
}
registerProcessor('raiku-frames', Frames);
