// What the Pi's Linux does for the apps (apps/shared/octiq_linux.h), played by the page:
// Giac in a worker, a practice shell, the browser's camera or a picked photo, a sample answer for the AI, made-up Wi-Fi.
const enc = new TextEncoder(), dec = new TextDecoder();
export const CAS = 0, AI = 1, TERMINAL = 2, CAMERA = 3, SYSTEM = 4;

export const AI_RULES = `You are the assistant inside a pocket calculator with a very small screen, for a sixth-form student. Be brief and clear: short sentences, usually under 120 words. Show the key steps. Put every formula on a line of its own between $ signs, written simply, for example $x^2-5x+6=0$, $x=(a+b)/(c)$, $((1)/(2))x^2$, $sqrt(x)$, $sin(x)$, $x<=3$. No LaTeX commands, no tables, no headings. Finish with the answer.`;
export const AI_ASKS = {
  solve: 'Solve the question in the photo. Show the working in short steps and end with the answer.',
  explain: 'Explain the question in the photo and the method, step by step, for someone who is stuck.',
  check: "The photo shows a student's working. Check it line by line. Say which line has the first mistake, if there is one, and put it right.",
};
export function aiTurns(q) {
  const turns = q.messages.map((m, i) => ({ role: m.role, content: (m.photo ? '[photo] ' : '') + (i === q.messages.length - 1 && AI_ASKS[q.ask] && m.photo ? AI_ASKS[q.ask] : m.text) }));
  turns[0].content = AI_RULES + '\n\n' + turns[0].content;
  return turns;
}

class Job {
  constructor() { this.bytes = []; this.end = 0; }
  put(x) { const b = typeof x === 'string' ? enc.encode(x) : x; for (const c of b) this.bytes.push(c); }
  finish(bad) { this.end = bad ? -2 : -1; }
}

export class Services {
  constructor({ log = () => {}, casSync = null, ask = null, base = '' } = {}) {
    this.log = log; this.casSync = casSync; this.ask = ask; this.base = base;
    this.jobs = []; this.photo = null; this.wifi = { on: true, now: 'Home', known: ['Home'] }; this.ssh = false;
  }
  start(id, q) {
    this.stop(id);
    const job = this.jobs[id] = new Job();
    if (id === CAS) this.cas(job, q);
    else if (id === AI) this.ai(job, q);
    else if (id === TERMINAL) this.shell(job);
    else if (id === CAMERA) this.camera(job);
    else this.system(job, q);
    return 1;
  }
  read(id, n) { const j = this.jobs[id]; if (!j) return -1; return j.bytes.length ? j.bytes.splice(0, n) : j.end; }
  write(id, bytes) { const j = this.jobs[id]; if (!j) return 0; j.input?.(bytes); return 1; }
  stop(id) { const j = this.jobs[id]; if (!j) return; this.jobs[id] = null; j.cancel?.(); }

  // ---- Giac
  cas(job, q) {
    if (this.casSync) { job.put(this.casSync(q)); return; }
    if (!this.worker && !this.noWorker) this.startCas();
    if (this.noWorker) { this.casHere(job, q); return; }
    const w = this.worker;
    w.onmessage = (e) => { if (e.data.reply !== undefined) { job.answered = true; job.put(e.data.reply); } else if (e.data.ready) this.log('Giac is ready'); };
    w.onerror = () => { this.worker = null; this.noWorker = true; this.casHere(job, q); };
    w.postMessage(q);
    // stopped: that worker may be busy for ever
    job.cancel = () => { if (this.worker === w && !job.answered) { w.terminate(); this.worker = null; this.startCas(); } };
  }
  startCas() {
    if (this.casSync || this.noWorker || this.worker) return;
    try { this.worker = new Worker(this.base + 'cas/worker.js'); } catch { this.noWorker = true; return; }
    this.worker.onmessage = (e) => { if (e.data.ready) this.log('Giac is ready'); };
    this.worker.onerror = () => { this.worker = null; this.noWorker = true; };
  }
  // where workers aren't allowed: in the page itself. A hard question then holds it up
  async casHere(job, q) {
    try {
      this.here ||= new Promise((ok, no) => {
        const load = (src) => new Promise((y, n) => document.head.append(Object.assign(document.createElement('script'), { src: this.base + src, onload: y, onerror: () => n(new Error(src)) })));
        globalThis.Module = { print() {}, printErr() {}, onRuntimeInitialized() { ok(globalThis.Module.cwrap('caseval', 'string', ['string'])); } };
        load('cas/questions.js').then(() => load('cas/giacwasm.js')).catch(no);
      });
      const caseval = await this.here;
      if (this.jobs[CAS] === job) job.put(globalThis.octiqCasReply(caseval, q));
    } catch (e) { this.log('Giac: ' + e.message); this.here = null; job.finish(true); }
  }

  // ---- the AI: only a sample answer here. The Pi uses its own keys (linux/services/octiq-ai)
  async ai(job, request) {
    const q = JSON.parse(request);
    const abort = new AbortController(); job.cancel = () => abort.abort();
    try {
      const ask = this.ask;
      if (!ask) { job.put(sampleAnswer(q)); job.finish(false); return; }
      let sent = 0;
      const images = q.photo && this.photo ? [await this.crop(q.photo)] : undefined;
      const r = await ask(aiTurns(q), { signal: abort.signal, cache: false, ...(images ? { images } : {}), onText: ({ text }) => { if (text === 'Thinking...') return; if (text.length > sent) { job.put(text.slice(sent)); sent = text.length; } } });
      if (r.text.length > sent) job.put(r.text.slice(sent));
      job.finish(false);
    } catch (e) {
      if (abort.signal.aborted) return;
      job.put('\x15' + ({ not_granted: "Not allowed.", rate_limited: 'Too many questions just now. Wait a minute.' }[e?.code] || 'No answer: ' + (e?.message || e))); job.finish(true);
    }
  }

  // ---- the camera
  async camera(job) {
    const c = this.view = canvas(320, 202);
    job.live = true; this.fresh = false;
    job.input = (b) => { if (dec.decode(b).includes('shot')) { job.live = false; this.keep(job); setTimeout(() => { if (this.jobs[CAMERA] === job) job.put('shot\n'); }, 150); } };
    job.cancel = () => { job.live = false; job.stream?.getTracks().forEach((t) => t.stop()); };
    if (!this.picked) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: 1280 } });
        if (this.jobs[CAMERA] !== job) { s.getTracks().forEach((t) => t.stop()); return; }
        const v = document.createElement('video'); v.srcObject = s; v.muted = true; v.playsInline = true; await v.play();
        job.stream = s; job.source = v;
      } catch { this.log('No camera here: showing a sample question. Choose a photo in the device panel to use your own'); }
    }
    const src = () => this.picked || job.source || (this.sample ||= sampleQuestion());
    const draw = () => {
      if (!job.live) return;
      const s = src(), w = s.videoWidth || s.width, h = s.videoHeight || s.height, k = Math.max(320 / w, 202 / h);
      c.getContext('2d').drawImage(s, (320 - w * k) / 2, (202 - h * k) / 2, w * k, h * k); this.fresh = true;
      job.full = { s, w, h, k };
      setTimeout(draw, job.source ? 60 : 300);
    };
    draw();
  }
  keep(job) {   // the photo, as sharp as it is, in the shape of the screen
    const { s, w, h, k } = job.full || {}; if (!s) return;
    const sw = 320 / k, sh = 202 / k, scale = Math.min(4, Math.max(1, 1280 / 320));
    this.photo = canvas(320 * scale, 202 * scale); this.photoScale = scale;
    this.photo.getContext('2d').drawImage(s, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 320 * scale, 202 * scale);
    this.view.getContext('2d').drawImage(this.photo, 0, 0, 320, 202); this.fresh = true;
  }
  async crop([x, y, w, h]) {
    const k = this.photoScale, c = canvas(w * k, h * k); c.getContext('2d').drawImage(this.photo, x * k, y * k, w * k, h * k, 0, 0, w * k, h * k);
    return c.convertToBlob ? c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }) : new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  }
  frame(w, h) {
    if (!this.fresh || !this.view) return null;
    this.fresh = false;
    const d = this.view.getContext('2d').getImageData(0, 0, w, h).data, out = new Uint16Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = (d[4 * i] >> 3) << 11 | (d[4 * i + 1] >> 2) << 5 | d[4 * i + 2] >> 3;
    return out;
  }

  // ---- Wi-Fi, SSH, updates: made up
  system(job, q) {
    const [what, ...a] = q.split('\n'), later = (ms, f) => setTimeout(() => { f(); job.finish(false); }, ms);
    const w = this.wifi;
    if (what === 'status') { job.put(`wifi=${w.on ? 'on' : 'off'}\nnetwork=${w.on ? w.now : ''}\nip=${w.on && w.now ? '192.168.1.23' : ''}\nssh=${this.ssh ? 'on' : 'off'}\nai=on the real calculator\nmodel=\nkey=none\nversion=1.0\n`); job.finish(false); }
    else if (what === 'wifi-scan') later(900, () => job.put(w.on ? 'Home\tpassword\t92\nCafe Free\topen\t61\nCMCC-5G\tpassword\t40\n' : ''));
    else if (what === 'wifi-join') later(1200, () => { if (a[1] && a[1].length < 8) job.put('error=Wrong password'); else { w.now = a[0]; if (!w.known.includes(a[0])) w.known.push(a[0]); job.put('ok=1'); } });
    else if (what === 'wifi-known') { job.put(`known=${+w.known.includes(a[0])}\n`); job.finish(false); }
    else if (what === 'wifi-forget') { w.known = w.known.filter((n) => n !== a[0]); if (w.now === a[0]) w.now = ''; job.put('ok=1'); job.finish(false); }
    else if (what === 'wifi') { w.on = a[0] === 'on'; if (!w.on) w.now = ''; else w.now = w.known[0] || ''; job.put('ok=1'); job.finish(false); }
    else if (what === 'ssh') { this.ssh = a[0] === 'on'; job.put('ok=1'); job.finish(false); }
    else if (what === 'update-check') later(1200, () => job.put('update=none'));
    else { job.put('error=Not in the simulator'); job.finish(false); }
  }

  // ---- a practice shell
  shell(job) {
    const files = this.disk ||= { 'notes.txt': 'Ask Mr Taylor about the projector.\nBuy: solder, M2 screws.\n', 'primes.py': 'print(*[n for n in range(2,30) if all(n%d for d in range(2,n))])\n' };
    let line = '', at = 0, past = [], back = 0; const PROMPT = '\x1b[32mderek@octiq\x1b[0m:\x1b[34m~\x1b[0m$ ';
    const say = (s) => job.put(s.replace(/\n/g, '\r\n'));
    say('\x1b[90mPractice shell: the real one runs on the Pi.\nType help.\x1b[0m\n' + PROMPT);
    const COMMANDS = {
      help: () => 'ls  cat  echo  rm  python3  date  pwd\nwhoami  uname  history  colors  clear  exit\n', pwd: () => '/home/derek\n', whoami: () => 'derek\n', uname: (a) => (a.length ? 'Linux octiq 6.12.47+rpt-rpi-v8 aarch64 GNU/Linux\n' : 'Linux\n'),
      date: () => new Date().toString().slice(0, 24) + '\n', ls: (a) => (a.includes('-l') ? Object.entries(files).map(([n, t]) => `-rw-r--r-- 1 derek derek ${String(t.length).padStart(5)} ${n}\n`).join('') : Object.keys(files).join('  ') + '\n'),
      cat: (a) => a.map((n) => files[n] ?? `cat: ${n}: No such file or directory\n`).join(''), rm: (a) => a.map((n) => (n in files ? (delete files[n], '') : `rm: cannot remove '${n}': No such file or directory\n`)).join(''),
      history: () => past.map((l, i) => `${String(i + 1).padStart(5)}  ${l}\n`).join(''), clear: () => '\x1b[H\x1b[2J\x1b[3J', colors: () => [...Array(8).keys()].map((i) => `\x1b[3${i}mink${i}\x1b[0m \x1b[4${i}m  \x1b[0m `).join('') + '\n',
      python3: (a) => { if (a[0] === 'primes.py' && files['primes.py']) return '2 3 5 7 11 13 17 19 23 29\n'; if (a[0] === '--version') return 'Python 3.13.5\n'; return a[0] ? `python3: can't open file '/home/derek/${a[0]}'\n` : 'The practice shell has no Python. The Python app does.\n'; },
    };
    const run = (l) => {
      if (!l.trim()) return ''; past.push(l);
      const m = l.match(/^\s*echo\s+(.*?)\s*(>>?)\s*(\S+)\s*$/); if (m) { files[m[3]] = (m[2] === '>>' ? files[m[3]] || '' : '') + m[1].replace(/^["']|["']$/g, '') + '\n'; return ''; }
      const [c, ...a] = l.trim().split(/\s+/); if (c === 'echo') return a.join(' ').replace(/^["']|["']$/g, '') + '\n';
      if (c === 'exit') { job.finish(false); return null; }
      return COMMANDS[c] ? COMMANDS[c](a) : `bash: ${c}: command not found\n`;
    };
    const show = (l) => { say('\r\x1b[K' + PROMPT + l); line = l; at = l.length; };
    let sequence = '';
    job.input = (b) => {
      if (b[0] === 0) return;   // a new size
      for (const ch of dec.decode(b)) {
        if (sequence || ch === '\x1b') { sequence += ch; if (sequence.length > 2 && /[A-Za-z~]/.test(ch)) { const k = ch; sequence = '';
          if (k === 'A' && back < past.length) show(past[past.length - ++back]); else if (k === 'B' && back > 0) show(--back ? past[past.length - back] : '');
          else if (k === 'D' && at > 0) { at--; say('\x1b[D'); } else if (k === 'C' && at < line.length) { at++; say('\x1b[C'); } } continue; }
        if (ch === '\r') { say('\n'); const r = run(line); line = ''; at = 0; back = 0; if (r === null) return; say(r + PROMPT); }
        else if (ch === '\x7f') { if (at) { line = line.slice(0, at - 1) + line.slice(at); at--; say('\b' + line.slice(at) + ' ' + '\b'.repeat(line.length - at + 1)); } }
        else if (ch === '\x03') { say('^C\n' + PROMPT); line = ''; at = 0; }
        else if (ch === '\t') { const w = line.slice(0, at).split(' ').pop(), f = [...Object.keys(files), ...(line.includes(' ') ? [] : Object.keys(COMMANDS))].filter((n) => w && n.startsWith(w)); if (f.length === 1) { const r = f[0].slice(w.length); line += r; at += r.length; say(r); } else if (f.length) say('\n' + f.join('  ') + '\n' + PROMPT + line); }
        else if (ch >= ' ') { line = line.slice(0, at) + ch + line.slice(at); at++; say(ch + line.slice(at) + (line.length > at ? `\x1b[${line.length - at}D` : '')); }
      }
    };
  }
}

function canvas(w, h) { if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h); return Object.assign(document.createElement('canvas'), { width: w, height: h }); }
function sampleAnswer(q) {
  return (q.photo ? '' : 'The AI only works on the real calculator, so this is a sample answer.\n\n') + 'Let the roots be r and r+1. Their sum is 5:\n$2r+1=5$\nso r is 2 and the roots are 2 and 3. k is their product:\n$k=2*3=6$\nCheck with the formula:\n$x=(5+sqrt(25-4*6))/(2)=3$';
}
function sampleQuestion() {
  const c = canvas(1280, 808), g = c.getContext('2d');
  g.fillStyle = '#76624f'; g.fillRect(0, 0, 1280, 808); g.save(); g.translate(90, 40); g.rotate(0.02); g.fillStyle = '#eeeae0'; g.fillRect(0, 0, 1130, 900); g.fillStyle = '#2d2a28'; g.font = '54px Georgia, serif';
  ['3   The roots of', '          x² − 5x + k = 0', '     differ by 1. Find k.', '', '4   Sketch the curve y = x³ − x', '     and mark its turning points.'].forEach((t, i) => g.fillText(t, 60, 110 + i * 92)); g.restore();
  return c;
}
