// The calculator face: photo-real face image, 320x240 screen canvas over the active area,
// SVG key outlines (face mm) for clicks/touches, scroll dial, LED, side power button, USB plug.
const SVGNS = 'http://www.w3.org/2000/svg';
// active area of the ILI9341 inside the bezel (layouts/_hidden/gen3.py SCR_X/SCR_Y/SCR_W/SCR_H)
export const SCR = { x: (90 - 64.8) / 2, y: 11.6, w: 64.8, h: 48.6 };
const MIN_HOLD = 60, GAP = 45;           // ms: firmware scans the matrix every few ms, so never shorter taps

const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Key press bookkeeping shared by pointer, PC keyboard and test hooks.
export class KeyCtl {
  constructor(sim) { this.sim = sim; this.held = new Map(); this.vis = new Map(); this.chain = Promise.resolve(); }
  bindVisual(code, el) { this.vis.set(code, el); }
  down(code, src) {
    let h = this.held.get(code);
    if (!h) { h = { srcs: new Set(), at: performance.now(), rel: null }; this.held.set(code, h); this.sim.key(code, true); this.vis.get(code)?.classList.add('down'); }
    if (h.rel) { clearTimeout(h.rel); h.rel = null; }
    h.srcs.add(src);
  }
  up(code, src) {
    const h = this.held.get(code); if (!h) return Promise.resolve();
    h.srcs.delete(src); if (h.srcs.size) return Promise.resolve();
    const wait = Math.max(0, MIN_HOLD - (performance.now() - h.at));
    return new Promise((res) => {
      h.rel = setTimeout(() => { this.held.delete(code); this.sim.key(code, false); this.vis.get(code)?.classList.remove('down'); res(); }, wait);
    });
  }
  async tap(code) { this.down(code, 'tap'); await sleep(MIN_HOLD); await this.up(code, 'tap'); await sleep(GAP); }
  // serialise keyboard-generated actions so prefixes (Ⅲ for letters) keep their order
  queue(fn) { this.chain = this.chain.then(fn).catch((e) => console.error(e)); return this.chain; }
  releaseAll() { for (const [code, h] of [...this.held]) { h.srcs.clear(); h.srcs.add('x'); this.up(code, 'x'); } }
}

// Keys that have moved: outline (place on the keypad) -> key that is there now. Key codes stay (see keys.c).
export const KEY_AT = { R2_TAB: 'FOR', R2_CTRL: 'R2_TAB', R2_ALT: 'R2_CTRL', R2_ALPHA: 'R2_ALT', FOR: 'R2_ALPHA' };

export function buildFace(root, { geo, keymap, keyctl, sim }) {
  const meta = geo.meta, byFace = {};
  for (const k of keymap.keys) byFace[k.face_id] = k;

  root.innerHTML = '';
  root.classList.add('face');
  const img = Object.assign(document.createElement('img'), { src: 'assets/face_normal.jpg', alt: 'OCTIQ 0xL1 calculator face', draggable: false, className: 'face-img' });
  const reveal = new Image(); reveal.src = 'assets/face_reveal.jpg';      // preload
  root.append(img);

  const pct = (v, total) => `${(v / total) * 100}%`;
  const screen = document.createElement('div');
  screen.className = 'screen';
  Object.assign(screen.style, { left: pct(SCR.x, meta.W), top: pct(SCR.y, meta.H), width: pct(SCR.w, meta.W), height: pct(SCR.h, meta.H) });
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 240, className: 'lcd' });
  const overlay = Object.assign(document.createElement('div'), { className: 'lcd-overlay' });
  screen.append(canvas, overlay);
  root.append(screen);

  const s = svg('svg', { viewBox: `0 0 ${meta.W} ${meta.H}`, class: 'keys' });
  root.append(s);

  // keys
  for (const kg of geo.keys) {
    const km = byFace[KEY_AT[kg.id] || kg.id]; if (!km) continue;
    const code = km.row * 9 + km.col;
    const poly = svg('polygon', { points: kg.pts.map((p) => p.join(',')).join(' '), class: `key k-${km.cls}`, 'data-code': code });
    const t = svg('title'); t.textContent = `${km.main}${km.shift ? ' · Ⅱ: ' + km.shift : ''}${km.alpha ? ' · Ⅲ: ' + km.alpha : ''}${km.linux ? ' · Linux: ' + km.linux : ''}  (code ${code})`;
    poly.append(t);
    s.append(poly);
    keyctl.bindVisual(code, poly);
  }

  // dial
  const d = meta.dial;
  const dialG = svg('g', { class: 'dial' });
  const dialHit = svg('circle', { cx: d.x, cy: d.y, r: d.r, class: 'dial-hit' });
  const mark = svg('line', { x1: d.x, y1: d.y - d.r * 0.55, x2: d.x, y2: d.y - d.r * 0.85, class: 'dial-mark' });
  dialG.append(dialHit, mark);
  const dt = svg('title'); dt.textContent = 'Scroll dial: mouse wheel, or drag around it'; dialG.append(dt);
  s.append(dialG);
  let dialAngle = 0;
  const turn = (n) => { if (!n) return; sim.encoder(n); dialAngle += n * 15; mark.setAttribute('transform', `rotate(${dialAngle} ${d.x} ${d.y})`); };
  let wheelAcc = 0;
  dialHit.addEventListener('wheel', (e) => {
    e.preventDefault();
    wheelAcc += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    const n = Math.trunc(wheelAcc / 50); if (n) { wheelAcc -= n * 50; for (let i = 0; i < Math.abs(n); i++) turn(Math.sign(n)); }
  }, { passive: false });
  let drag = null;
  const ang = (e) => { const r = s.getBoundingClientRect(), k = r.width / meta.W; return Math.atan2(e.clientY - (r.top + d.y * k), e.clientX - (r.left + d.x * k)) * 180 / Math.PI; };
  dialHit.addEventListener('pointerdown', (e) => { drag = { id: e.pointerId, a: ang(e), acc: 0 }; dialHit.setPointerCapture(e.pointerId); e.preventDefault(); });
  dialHit.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const a = ang(e); let da = a - drag.a; if (da > 180) da -= 360; if (da < -180) da += 360; drag.a = a; drag.acc += da;
    while (Math.abs(drag.acc) >= 24) { const n = Math.sign(drag.acc); drag.acc -= n * 24; turn(n); }
  });
  const endDrag = () => { drag = null; };
  dialHit.addEventListener('pointerup', endDrag); dialHit.addEventListener('pointercancel', endDrag);

  // LED
  const led = svg('circle', { cx: meta.led[0], cy: meta.led[1], r: 0.95, class: 'led' });
  s.append(led);

  // pointer handling for keys (multi-touch: one press per pointer)
  const ptr = new Map();
  s.addEventListener('pointerdown', (e) => {
    const code = e.target.dataset?.code; if (code === undefined) return;
    e.preventDefault();
    ptr.set(e.pointerId, +code); keyctl.down(+code, 'p' + e.pointerId);
    try { s.setPointerCapture(e.pointerId); } catch {}
  });
  const rel = (e) => { const c = ptr.get(e.pointerId); if (c === undefined) return; ptr.delete(e.pointerId); keyctl.up(c, 'p' + e.pointerId); };
  s.addEventListener('pointerup', rel); s.addEventListener('pointercancel', rel); s.addEventListener('lostpointercapture', rel);
  s.addEventListener('contextmenu', (e) => e.preventDefault());

  // side power button (SW3) on the right edge
  const pb = Object.assign(document.createElement('button'), { className: 'side-btn', title: 'Side power button (SW3): press = start Pi / ask Linux to shut down; hold 4 s = force off. Key: End' });
  pb.setAttribute('aria-label', 'Side power button');
  Object.assign(pb.style, { top: pct(meta.side_btn_y - 5, meta.H), height: pct(10, meta.H) });
  const pbDown = (e) => { e.preventDefault(); pb.classList.add('down'); sim.powerButton(true); pb.setPointerCapture?.(e.pointerId); };
  const pbUp = () => { if (!pb.classList.contains('down')) return; pb.classList.remove('down'); sim.powerButton(false); };
  pb.addEventListener('pointerdown', pbDown); pb.addEventListener('pointerup', pbUp); pb.addEventListener('pointercancel', pbUp);
  root.append(pb);

  // USB-C plug at the bottom edge
  const usb = Object.assign(document.createElement('div'), { className: 'usb-plug', title: 'USB-C plugged in' });
  Object.assign(usb.style, { left: pct(meta.usb_x - 4.5, meta.W), width: pct(9, meta.W) });
  root.append(usb);

  return {
    canvas, overlay,
    setReveal(on) { img.src = on ? 'assets/face_reveal.jpg' : 'assets/face_normal.jpg'; root.classList.toggle('reveal', on); },
    setLeds({ red, green }) { led.setAttribute('class', 'led' + (red && green ? ' amber' : red ? ' red' : green ? ' green' : '')); },
    setBacklight(l) { canvas.style.filter = `brightness(${Math.sqrt(l / 255).toFixed(3)})`; },  // perceived brightness ~ sqrt(PWM duty),
    setUsb(on) { usb.classList.toggle('on', !!on); },
    setPowerBtn(down) { pb.classList.toggle('down', down); },
    setOverlay(text) { overlay.textContent = text || ''; overlay.classList.toggle('on', !!text); },
  };
}
