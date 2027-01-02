'use strict';
// Decodes a WAV off the main process's thread (main/audio.js): decoding is seconds of CPU for a long
// recording, which would otherwise stall every window.
// workerData: { wav (Uint8Array), baud } → posts { result } (decodeWav's) or { error }
const { parentPort, workerData } = require('worker_threads');
const { decodeWav } = require('./audiomodem');

try {
  parentPort.postMessage({ result: decodeWav(Buffer.from(workerData.wav), { baud: workerData.baud }) });
} catch (err) {
  parentPort.postMessage({ error: err.message });
}
