// Runs on the audio thread for a meeting recording (meeting.js): input 0 is the microphone, input 1 the computer's sound. Both go
// out as blocks of 40 ms from the same clock, so they stay together, with a mix of the two.
const BLOCK = 1920; // 15 turns of 128 samples, and two Opus packets
class Meeting extends AudioWorkletProcessor {
  constructor() {
    super();
    this.at = 0; this.paused = false; this.fresh();
    this.port.onmessage = (e) => { this.paused = e.data.paused; };
  }
  fresh() { this.me = new Float32Array(BLOCK); this.others = new Float32Array(BLOCK); }
  process(inputs) {
    if (this.paused) return true;
    const me = inputs[0]?.[0], others = inputs[1]?.[0];
    if (me) this.me.set(me, this.at);
    if (others) this.others.set(others, this.at);
    this.at += 128;
    if (this.at >= BLOCK) {
      const mix = new Float32Array(BLOCK); let a = 0, b = 0;
      for (let i = 0; i < BLOCK; i++) { const x = this.me[i], y = this.others[i]; mix[i] = Math.max(-1, Math.min(1, x + y)); a = Math.max(a, Math.abs(x)); b = Math.max(b, Math.abs(y)); }
      this.port.postMessage({ me: this.me, others: this.others, mix, level: { me: a, others: b } }, [this.me.buffer, this.others.buffer, mix.buffer]);
      this.at = 0; this.fresh();
    }
    return true;
  }
}
registerProcessor('meeting', Meeting);
