// Device panel: battery / USB / Pi / screen owner / LEDs / backlight / camera / UART + console logs.
import { describe, encodeFrame, TYPE, TYPES, utf8 } from './uart.js';
import { KEY_HELP } from './keyboard.js';
import { examLight } from './examlight.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MAX_ROWS = 400;

export function buildPanel(root, { sim, face, keymap }) {
  const keyName = (c) => { const k = keymap.keys.find((k) => k.row * 9 + k.col === c); return k ? `${c} ${k.main}` : String(c); };
  root.innerHTML = `
  <section class="card">
    <h2>Your code</h2>
    <div class="row buttons">
      <label class="filebtn">Load fw.wasm<input id="fwFile" type="file" accept=".wasm"></label>
      <button id="fwClear">Empty</button> <span class="small">RP2040: <b id="fwName"></b></span>
    </div>
    <div class="row buttons">
      <label class="filebtn">Load linux.wasm<input id="lxFile" type="file" accept=".wasm"></label>
      <button id="lxClear">Empty</button> <span class="small">Pi: <b id="lxName"></b></span>
    </div>
    <p class="small">Or drop .wasm files onto the page. Build them to the ABI in docs/INTERFACE.md (reactor modules, no main, export memory). Empty slots run a key tester.</p>
  </section>

  <section class="card">
    <h2>Power</h2>
    <label class="row">Battery <input id="bat" type="range" min="0" max="100" value="${sim.batt.pct}"> <output id="batPct"></output></label>
    <label class="row">Cell voltage <input id="mv" type="number" min="2800" max="4350" step="10"> mV</label>
    <div class="row">
      <label class="switch"><input id="usb" type="checkbox"><span></span> USB plugged</label>
      <span id="chg" class="pill"></span>
    </div>
    <label class="row small"><input id="drift" type="checkbox"> let the battery drain / charge over time</label>
  </section>

  <section class="card">
    <h2>Intro</h2>
    <div class="row buttons"><button id="intro">Play the intro</button></div>
    <p class="small">What a new calculator shows first. It plays by itself once.</p>
  </section>

  <section class="card">
    <h2>Exam light</h2>
    <div class="row"><label class="switch"><input id="exam" type="checkbox"><span></span> Show it</label></div>
    <p class="small">How the exam version would look. It locks nothing and is only on this page.</p>
  </section>

  <section class="card">
    <h2>Files <span class="small">(USB drive)</span></h2>
    <div id="files" class="files small"></div>
    <div class="row buttons"><label class="filebtn">Copy a file in<input id="fileIn" type="file" multiple accept=".csv,.txt,.py,.png"></label>
      <span id="filesUsed" class="small"></span></div>
  </section>

  <section class="card">
    <h2>Pi Zero 2 W</h2>
    <div class="row">Status <span id="pi" class="pill"></span></div>
    <label class="row">Boot delay
      <select id="boot"><option value="0">instant</option><option value="1000">1 s</option><option value="3000" selected>3 s</option><option value="10000">10 s</option><option value="30000">30 s (realistic)</option></select>
    </label>
    <div class="row">Screen owner <span id="owner" class="pill"></span></div>
    <div class="row">LEDs <span class="lamp" id="ledR"></span> red <span class="lamp" id="ledG"></span> green</div>
    <div class="row">Backlight <span class="bar"><span id="blBar"></span></span> <output id="bl"></output></div>
    <div class="row buttons">
      <button id="pwr" title="Same as the side button (End key)">Side button</button>
      <button id="reset">Reset RP2040</button>
      <label class="switch"><input id="reveal" type="checkbox"><span></span> Linux legends</label>
    </div>
    <div class="row small">RP2040: <b id="fwKind"></b> · Pi: <b id="lxKind"></b></div>
  </section>

  <section class="card">
    <h2>Camera</h2>
    <div class="row"><label class="filebtn">Pick photo<input id="cam" type="file" accept="image/*" capture="environment"></label>
      <canvas id="camPrev" width="80" height="60"></canvas><span id="camMsg" class="small"></span></div>
  </section>

  <section class="card grow">
    <h2>UART <span class="small">RP2040 ⇄ Pi, 1 Mbaud</span></h2>
    <div class="row buttons small">
      <label><input id="hideBatt" type="checkbox" checked> hide BATT</label>
      <label><input id="hideKey" type="checkbox"> hide KEY</label>
      <label><input id="pause" type="checkbox"> pause</label>
      <button id="clr">Clear</button>
    </div>
    <div id="uart" class="log"></div>
    <form id="inj" class="row small inject">
      <select id="injDir"><option value="pi>rp">Pi → RP</option><option value="rp>pi">RP → Pi</option></select>
      <select id="injType">${Object.entries(TYPES).map(([v, n]) => `<option value="${v}"${n === 'CALC' ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <input id="injPay" placeholder="text, or hex bytes for binary types" value="sin(30)">
      <button>Send</button>
    </form>
  </section>

  <section class="card">
    <h2>Console</h2>
    <div id="con" class="log short"></div>
  </section>

  <details class="card help"><summary>PC keyboard</summary>
    <table>${KEY_HELP.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</table>
    <p class="small">Clicks and multi-touch work on every key. The scroll dial takes the mouse wheel or a circular drag.
    URL options: <code>?mock=fw</code>, <code>?mock=linux</code>, <code>?mock=all</code> ignore any fw.wasm / linux.wasm next to the page.</p>
    <p><button id="wipe">Clear saved storage</button></p>
  </details>`;

  // ---- files (the calculator's flash file system, kept in browser storage) ----
  const filesEl = root.querySelector('#files');
  function drawFiles() {
    const list = sim.files.list();
    const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);
    filesEl.innerHTML = list.length ? list.map((f) => `<div class="row filerow"><span class="fname">${esc(f.name)}</span><span>${kb(f.size)}</span>
      <a href="#" data-get="${esc(f.name)}">save</a> <a href="#" data-del="${esc(f.name)}">delete</a></div>`).join('') : '<div class="row">No files yet. Ⅱ then 7 saves the screen.</div>';
    root.querySelector('#filesUsed').textContent = `${kb(list.reduce((a, f) => a + f.size, 0))} of 10 MB`;
  }
  sim.files.dispatch = () => drawFiles();
  filesEl.addEventListener('click', (e) => {
    const t = e.target; if (t.tagName !== 'A') return; e.preventDefault();
    if (t.dataset.get) {
      const name = t.dataset.get, d = sim.files.read(name); if (!d) return;
      const type = name.endsWith('.png') ? 'image/png' : 'text/plain';
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([d], { type })); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } else if (t.dataset.del) { sim.files.remove(t.dataset.del); }
  });
  root.querySelector('#fileIn').addEventListener('change', async (e) => {
    for (const f of e.target.files) {
      const name = f.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-31);
      sim.files.write(name, new Uint8Array(await f.arrayBuffer()));
    }
    e.target.value = '';
  });
  drawFiles();

  // ---- your code ----
  async function loadFile(file, slot) {
    try {
      const mod = await WebAssembly.compile(await file.arrayBuffer());
      await sim.useModule(slot === 'lx' ? 'lx' : 'fw', mod, file.name);
    } catch (e) { sim.log(`${file.name}: not a valid wasm module (${e.message})`); }
    refresh();
  }
  $('#fwFile', root).addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadFile(f, 'fw'); e.target.value = ''; });
  $('#lxFile', root).addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadFile(f, 'lx'); e.target.value = ''; });
  $('#fwClear', root).addEventListener('click', async () => { await sim.useModule('fw', null); refresh(); });
  $('#lxClear', root).addEventListener('click', async () => { await sim.useModule('lx', null); refresh(); });

  // ---- power ----
  const bat = $('#bat', root), mv = $('#mv', root), usb = $('#usb', root);
  bat.addEventListener('input', () => { sim._pf = +bat.value; sim.setBattery({ pct: +bat.value }); });
  mv.addEventListener('change', () => sim.setBattery({ mv: +mv.value }));
  usb.addEventListener('change', () => sim.setBattery({ usb: usb.checked }));
  $('#intro', root).addEventListener('click', () => { if (sim.owner !== 'rp2040') return; for (let i = 0; i < 2; i++) { sim.key(20, 1); sim.key(20, 0); } setTimeout(() => sim.callFw('fw_welcome', 1), 120); });
  const light = examLight(sim); $('#exam', root).addEventListener('change', (e) => light(e.target.checked));
  $('#drift', root).addEventListener('change', (e) => { sim.autoBatt = e.target.checked; sim._pf = sim.batt.pct; });
  $('#boot', root).addEventListener('change', (e) => { sim.bootDelay = +e.target.value; });
  $('#reset', root).addEventListener('click', () => sim.resetFw());
  $('#reveal', root).addEventListener('change', (e) => face.setReveal(e.target.checked));
  const pwr = $('#pwr', root);
  pwr.addEventListener('pointerdown', (e) => { e.preventDefault(); sim.powerButton(true); face.setPowerBtn(true); });
  const pwrUp = () => { sim.powerButton(false); face.setPowerBtn(false); };
  pwr.addEventListener('pointerup', pwrUp); pwr.addEventListener('pointerleave', (e) => { if (e.buttons) pwrUp(); });
  $('#wipe', root).addEventListener('click', () => { try { Object.keys(localStorage).filter((k) => k.startsWith('octiq.')).forEach((k) => localStorage.removeItem(k)); } catch {} conLine('sim', 'storage cleared'); });

  const PI_LABEL = { off: 'off', booting: 'booting', starting: 'booting', running: 'running', halting: 'halting', halted: 'halted · waiting for power cut', crashed: 'crashed' };
  function refresh() {
    const b = sim.batt;
    bat.value = Math.round(b.pct); $('#batPct', root).textContent = `${Math.round(b.pct)}%`;
    if (document.activeElement !== mv) mv.value = b.mv;
    usb.checked = b.usb;
    const chg = $('#chg', root); chg.textContent = !b.usb ? 'on battery' : sim.charging ? 'charging' : 'full'; chg.className = 'pill ' + (b.usb ? 'cobalt' : '');
    const pi = $('#pi', root); pi.textContent = PI_LABEL[sim.pi]; pi.className = 'pill pi-' + sim.pi;
    const ow = $('#owner', root); ow.textContent = sim.owner === 'pi' ? 'Pi (PI_PWR_EN=1)' : 'RP2040'; ow.className = 'pill ' + (sim.owner === 'pi' ? 'coral' : 'cobalt');
    $('#fwKind', root).textContent = sim.fwKind + (sim.fwDead ? ' (trapped)' : ''); $('#lxKind', root).textContent = sim.lxKind;
    $('#fwName', root).textContent = sim.fwKind; $('#lxName', root).textContent = sim.lxKind;
    face.setUsb(b.usb);
    const ov = sim.pi === 'booting' || sim.pi === 'starting' ? `Starting Linux… ${((sim.millis() - sim.bootAt) / 1000).toFixed(1)} s`
      : sim.pi === 'halting' || sim.pi === 'halted' ? 'Shutting down…' : sim.pi === 'crashed' ? 'linux side crashed (see console)' : sim.fwDead ? 'firmware trapped (see console)' : '';
    face.setOverlay(ov);
  }
  sim.addEventListener('state', refresh);
  setInterval(() => { if (sim.pi === 'booting' || sim.pi === 'starting') refresh(); }, 100);
  sim.addEventListener('leds', ({ detail: l }) => { $('#ledR', root).classList.toggle('on', l.red); $('#ledG', root).classList.toggle('on', l.green); face.setLeds(l); });
  sim.addEventListener('backlight', ({ detail: l }) => { $('#bl', root).textContent = l; $('#blBar', root).style.width = `${(l / 255) * 100}%`; face.setBacklight(l); });

  // ---- camera ----
  $('#cam', root).addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const msg = $('#camMsg', root);
    try {
      const bmp = await createImageBitmap(f), k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      const pv = $('#camPrev', root), s = Math.min(80 / cv.width, 60 / cv.height); pv.getContext('2d').clearRect(0, 0, 80, 60); pv.getContext('2d').drawImage(cv, 0, 0, cv.width * s, cv.height * s);
      sim.services.picked = cv;
      msg.textContent = 'In the AI app, CAMERA (F1) sees it';
    } catch (err) { msg.textContent = 'could not read image: ' + err.message; }
    e.target.value = '';
  });

  // ---- UART log ----
  const uart = $('#uart', root), con = $('#con', root);
  const hideBatt = $('#hideBatt', root), hideKey = $('#hideKey', root), pause = $('#pause', root);
  const atBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  function add(el, html, cls) {
    const stick = atBottom(el);
    const r = document.createElement('div'); r.className = 'ln ' + (cls || ''); r.innerHTML = html; el.append(r);
    while (el.childElementCount > MAX_ROWS) el.firstElementChild.remove();
    if (stick) el.scrollTop = el.scrollHeight;
    return r;
  }
  const ts = (t) => (t / 1000).toFixed(3).padStart(8, ' ');
  const DIR = { 'rp>pi': '<span class="dir rp">RP→Pi</span>', 'pi>rp': '<span class="dir pi">Pi→RP</span>' };
  sim.addEventListener('frame', ({ detail: { dir, f, t, dropped } }) => {
    if (pause.checked) return;
    const d = describe(f, keyName);
    if ((hideBatt.checked && d.name === 'BATT') || (hideKey.checked && (d.name === 'KEY' || d.name === 'ENC'))) return;
    const crc = f.ok ? '<span class="ok">crc ok</span>' : `<span class="bad">CRC BAD ${f.crc.toString(16)}≠${f.calc.toString(16)}</span>`;
    add(uart, `<span class="t">${ts(t)}</span>${DIR[dir]}<b class="ty">${esc(d.name)}</b><span class="pl">${esc(d.text)}</span>${crc}${dropped ? ' <span class="small">(Pi not listening)</span>' : ''}`, f.ok ? '' : 'err');
  });
  let lastJunk = null;
  sim.addEventListener('junk', ({ detail: { dir, b } }) => {
    if (pause.checked) return;
    if (lastJunk && lastJunk.dir === dir && uart.lastElementChild === lastJunk.el && lastJunk.n < 32) { lastJunk.el.querySelector('.pl').textContent += ' ' + b.toString(16).padStart(2, '0'); lastJunk.n++; return; }
    const el = add(uart, `<span class="t">${ts(sim.millis())}</span>${DIR[dir]}<b class="ty">junk</b><span class="pl">${b.toString(16).padStart(2, '0')}</span>`, 'err');
    lastJunk = { dir, el, n: 1 };
  });
  $('#clr', root).addEventListener('click', () => { uart.innerHTML = ''; });
  $('#inj', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const type = +$('#injType', root).value, raw = $('#injPay', root).value;
    let payload;
    if (type === TYPE.CALC || type === TYPE.LOG) payload = utf8.encode(raw);
    else payload = raw.trim() ? raw.trim().split(/[\s,]+/).map((x) => parseInt(x, 16) & 255) : [];
    sim.inject($('#injDir', root).value, encodeFrame(type, payload));
  });

  function conLine(src, s) { add(con, `<span class="t">${ts(sim.millis())}</span><span class="src src-${src}">${esc(src)}</span> ${esc(s)}`); }
  sim.addEventListener('log', ({ detail: { src, s } }) => conLine(src, s));

  refresh();
  return { refresh, loadFile };
}
