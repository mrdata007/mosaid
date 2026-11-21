// Mic capture worklet ("Parler à Said", plan §3.1): hands the first input channel to the page in chunks of
// about 20 ms. The page turns them into 16 kHz Int16 frames of 40 ms (protocol.ts MicFramer, tested there).
// Plain JavaScript loaded with audioWorklet.addModule (a file of this origin: the CSP allows 'self' only).
class MosaidMic extends AudioWorkletProcessor {
  constructor() {
    super();
    // sampleRate is a global of the worklet scope
    this.size = Math.max(128, Math.round(sampleRate * 0.02));
    this.buf = new Float32Array(this.size);
    this.filled = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) {
      let i = 0;
      while (i < ch.length) {
        const n = Math.min(ch.length - i, this.size - this.filled);
        this.buf.set(ch.subarray(i, i + n), this.filled);
        this.filled += n;
        i += n;
        if (this.filled === this.size) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.size);
          this.filled = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('mosaid-mic', MosaidMic);
