// Node helper worker for smp.js (worker_threads). The browser page builds the same thing from a Blob.
const { parentPort } = require('worker_threads');
const S = require('./smp.js');
const handle = S.helperMain(m => parentPort.postMessage(m));
parentPort.on('message', handle);
