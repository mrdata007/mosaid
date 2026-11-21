// Playback worklet ("Parler à Said", plan §3.1): a ring buffer of Float32 mono samples at the context's rate.
// Messages from the page: a Float32Array = queue it; 'clear' = empty the queue at once (barge-in: the next
// render quantum, under 3 ms, is silent). Over 30 s queued, new samples are dropped (the server ends with
// slow_network long before). Plain JavaScript loaded with audioWorklet.addModule.
class MosaidPlayback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = Math.round(sampleRate * 30);
    this.ring = new Float32Array(this.cap);
    this.read = 0;
    this.size = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d === 'clear') {
        this.read = 0;
        this.size = 0;
        return;
      }
      if (!(d instanceof Float32Array)) return;
      const n = Math.min(d.length, this.cap - this.size);
      let write = (this.read + this.size) % this.cap;
      for (let i = 0; i < n; i++) {
        this.ring[write] = d[i];
        write = write + 1 === this.cap ? 0 : write + 1;
      }
      this.size += n;
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.size > 0) {
        out[i] = this.ring[this.read];
        this.read = this.read + 1 === this.cap ? 0 : this.read + 1;
        this.size--;
      } else {
        out[i] = 0;
      }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    return true;
  }
}

registerProcessor('mosaid-playback', MosaidPlayback);
