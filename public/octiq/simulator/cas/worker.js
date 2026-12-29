// Giac in a worker of its own: a hard question can be stopped, and the calculator never waits for it.
var waiting = null, caseval = null;
var Module = { print() {}, printErr() {}, onRuntimeInitialized() {
  caseval = Module.cwrap('caseval', 'string', ['string']);
  postMessage({ ready: true });
  if (waiting !== null) { const q = waiting; waiting = null; postMessage({ reply: octiqCasReply(caseval, q) }); }
} };
onmessage = (e) => { if (caseval) postMessage({ reply: octiqCasReply(caseval, e.data) }); else waiting = e.data; };
importScripts('questions.js', 'giacwasm.js');
