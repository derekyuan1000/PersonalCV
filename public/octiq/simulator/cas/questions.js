// Calc's questions to Giac (apps/calculation/octiq_cas.cpp): "RR\n" (angle unit, real or complex), then one a line.
// Replies joined by 0x1E, each with its decimals after 0x1F if its exact form is a rootof. The end: 0x04.
// linux/cas/octiq-cas.cc does the same on the Pi.
function octiqCasReply(caseval, request) {
  const [header, ...lines] = request.split('\n');
  const run = (s) => { try { return String(caseval(s)); } catch (e) { return 'undef'; } };
  run('angle_radian:=' + (header[0] === 'R' ? 1 : 0)); if (header[0] === 'G') run('angle_mode:=2');
  run('complex_mode:=' + (header[1] === 'C' ? 1 : 0));
  return lines.map((l) => { const r = run(l); return /rootof/.test(r) ? r + '\x1f' + run('evalf(' + r + ')') : r; }).join('\x1e') + '\x04';
}
if (typeof module !== 'undefined' && module.exports) module.exports = { octiqCasReply };
