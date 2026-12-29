// The simulated board: RP2040 (fw.wasm or mock) + Pi Zero 2 W (linux.wasm or mock) + the panel,
// screen mux, battery, LEDs, backlight and the UART between them. No DOM here except the canvas.
import { fetchModule, instantiate, WasiExit } from './wasm.js';
import { FrameParser, TYPE, encodeFrame } from './uart.js';
import { Services } from './services.js';
import { createBlankFw, createBlankLinux } from '../mock/blank.js';

export const W = 320, H = 240;
const dec = new TextDecoder();
const enc = new TextEncoder();

// User files kept in browser storage, standing in for the board's flash file system.
// Each file is one key (base64); an index key keeps names, sizes and times.
export class FileStore {
  constructor(prefix = 'octiq.file.') { this.prefix = prefix; this.capacity = 10 * 1024 * 1024; }
  index() { try { return JSON.parse(localStorage.getItem(this.prefix + '#') || '{}'); } catch { return {}; } }
  saveIndex(ix) { localStorage.setItem(this.prefix + '#', JSON.stringify(ix)); }
  list() { const ix = this.index(); return Object.keys(ix).sort().map((name) => ({ name, ...ix[name] })); }
  read(name) {
    const s = localStorage.getItem(this.prefix + name); if (s == null) return null;
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  }
  write(name, bytes) {
    let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    localStorage.setItem(this.prefix + name, btoa(s));
    const ix = this.index(); ix[name] = { size: bytes.length, time: Math.floor((Date.now() - new Date(2026, 0, 1).getTime()) / 1000) }; this.saveIndex(ix);
    this.dispatch?.();
  }
  remove(name) {
    const ix = this.index(); if (!ix[name]) return false;
    delete ix[name]; localStorage.removeItem(this.prefix + name); this.saveIndex(ix); this.dispatch?.(); return true;
  }
  rename(a, b) {
    const d = this.read(a); const ix = this.index(); if (!d || ix[b]) return false;
    const t = ix[a].time; this.write(b, d); this.remove(a); const ix2 = this.index(); ix2[b].time = t; this.saveIndex(ix2); return true;
  }
}

// LiPo open-circuit estimate, used to derive mV from the % slider
const CURVE = [[0, 3300], [5, 3500], [10, 3600], [20, 3690], [40, 3780], [60, 3870], [80, 4000], [100, 4180]];
export function pctToMv(p) {
  for (let i = 1; i < CURVE.length; i++) if (p <= CURVE[i][0]) {
    const [p0, v0] = CURVE[i - 1], [p1, v1] = CURVE[i];
    return Math.round(v0 + ((v1 - v0) * (p - p0)) / (p1 - p0));
  }
  return 4180;
}

export class Sim extends EventTarget {
  constructor({ keys, canvas, force = {} }) {
    super();
    this.files = new FileStore();
    this.services = new Services({ base: force.base || '', log: (s) => this.log(s, 'linux'), ...(force.services || {}) });
    this.keys = keys; this.force = force;
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.img = this.ctx.createImageData(W, H); this.img.data.fill(0); for (let i = 3; i < this.img.data.length; i += 4) this.img.data[i] = 255;
    this.dirty = true;
    this.t0 = performance.now();
    this.millis = () => ((performance.now() - this.t0) | 0);
    this.bootDelay = 3000;
    this.pi = 'off';            // off | booting | running | halting | halted | crashed
    this.owner = 'rp2040';      // who drives the panel (mux select = PI_PWR_EN)
    this.batt = { pct: 80, mv: pctToMv(80), usb: false };
    this.leds = { red: false, green: false };
    this.backlight = 0;
    this.gen = 0;               // Pi power generation (async boot guard)
    this.later = [];            // calls into wasm deferred out of import callbacks
    this.toPi = []; this.toFw = [];
    this.fwParser = new FrameParser((f) => this.onFrame('rp>pi', f), (b) => this.emit('junk', { dir: 'rp>pi', b }));
    this.piParser = new FrameParser((f) => this.onFrame('pi>rp', f), (b) => this.emit('junk', { dir: 'pi>rp', b }));
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  log(s, src = 'sim') { this.emit('log', { src, s }); }
  changed() { this.emit('state'); }

  // ---------- loading ----------
  async load() {
    [this.fwMod, this.lxMod] = await Promise.all([
      this.force.fw ? null : fetchModule((this.force.base || '') + 'fw.wasm'),
      this.force.linux ? null : fetchModule((this.force.base || '') + 'linux.wasm'),
    ]);
    this.fwKind = this.fwMod ? 'fw.wasm' : 'empty';
    this.lxKind = this.lxMod ? 'linux.wasm' : 'empty';
    this.log(`RP2040: ${this.fwKind}, Pi: ${this.lxKind}`);
    await this.startFw();
    this.timer = setInterval(() => this.tick(), 4);
    const present = () => { if (this.dirty) { this.ctx.putImageData(this.img, 0, 0); this.dirty = false; this.overlay?.(this.ctx, this.img); } requestAnimationFrame(present); };
    requestAnimationFrame(present);
  }

  // load (or unload with null) your own build into a slot; name is shown in the panel
  async useModule(slot, module, name) {
    if (slot === 'fw') {
      this.fwMod = module; this.fwKind = module ? name || 'fw.wasm' : 'empty';
      this.log(`RP2040 slot: ${this.fwKind}`); await this.resetFw();
    } else {
      this.lxMod = module; this.lxKind = module ? name || 'linux.wasm' : 'empty';
      this.log(`Pi slot: ${this.lxKind}` + (this.pi !== 'off' ? ' (power-cycle the Pi to start it)' : ''));
      this.changed();
    }
  }

  memView(side) { const m = side.memory(); return m ? m.buffer : null; }

  blitFrom(side, x, y, w, h, ptr) {
    const buf = this.memView(side); if (!buf) return;
    const src = new DataView(buf), d = this.img.data;
    for (let r = 0; r < h; r++) {
      const yy = y + r; if (yy < 0 || yy >= H) continue;
      for (let c = 0; c < w; c++) {
        const xx = x + c; if (xx < 0 || xx >= W) continue;
        const v = src.getUint16(ptr + (r * w + c) * 2, true), o = (yy * W + xx) * 4;
        d[o] = ((v >> 11) & 31) * 255 / 31; d[o + 1] = ((v >> 5) & 63) * 255 / 63; d[o + 2] = (v & 31) * 255 / 31;
      }
    }
    this.dirty = true;
  }
  clearScreen(rgb = [0, 0, 0]) { const d = this.img.data; for (let i = 0; i < d.length; i += 4) { d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; } this.dirty = true; }
  str(side, ptr, len) { const b = this.memView(side); return b ? dec.decode(new Uint8Array(b, ptr, len)) : ''; }

  // ---------- main memory and files ----------
  // Both sides use the same browser storage. On the board the RP2040 has the files and the two copy main memory
  // over the link when the mode changes; here the copy is simply the one image.
  storageEnv(side) {
    return {
      js_store_read: (key, ptr, len) => {
        try {
          const s = localStorage.getItem('octiq.store.' + (key >>> 0)); if (s == null) return 0;
          const bin = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
          new Uint8Array(this.memView(side()), ptr, len).set(bin.subarray(0, len)); return 1;
        } catch { return 0; }
      },
      js_store_write: (key, ptr, len) => {
        try {
          const b = new Uint8Array(this.memView(side()), ptr, len); let s = '';
          for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
          localStorage.setItem('octiq.store.' + (key >>> 0), btoa(s)); return 1;
        } catch { return 0; }
      },
      // streamed saves (the firmware writes main memory in pieces; the board can't hold a copy)
      js_store_begin: (key) => { this.storeKey = key >>> 0; this.storeParts = []; return 1; },
      js_store_append: (ptr, len) => { if (!this.storeParts) return 0; this.storeParts.push(new Uint8Array(this.memView(side()), ptr, len).slice()); return 1; },
      js_store_end: () => {
        const parts = this.storeParts; this.storeParts = null; if (!parts) return 0;
        const all = new Uint8Array(parts.reduce((n, b) => n + b.length, 0)); let o = 0;
        for (const b of parts) { all.set(b, o); o += b.length; }
        try {
          let s = ''; for (let i = 0; i < all.length; i += 0x8000) s += String.fromCharCode.apply(null, all.subarray(i, i + 0x8000));
          localStorage.setItem('octiq.store.' + this.storeKey, btoa(s)); this.storeCache = null; return 1;
        } catch { return 0; }
      },
      js_store_read_at: (key, off, ptr, len) => {
        try {
          if (!this.storeCache || this.storeCache.key !== (key >>> 0)) {
            const s = localStorage.getItem('octiq.store.' + (key >>> 0)); if (s == null) return 0;
            this.storeCache = { key: key >>> 0, data: Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) };
          }
          const d = this.storeCache.data; if (off >= d.length) return 0;
          const n = Math.min(len, d.length - off); new Uint8Array(this.memView(side()), ptr, n).set(d.subarray(off, off + n)); return n;
        } catch { return 0; }
      },
      // streamed file writes and reads at an offset
      js_file_open_write: (np, nl) => { this.fileWrite = { name: this.str(side(), np, nl), parts: [] }; return 1; },
      js_file_write_chunk: (h, p, l) => { if (h !== 1 || !this.fileWrite) return 0; this.fileWrite.parts.push(new Uint8Array(this.memView(side()), p, l).slice()); return 1; },
      js_file_close_write: (h, keep) => {
        const w = this.fileWrite; this.fileWrite = null; if (h !== 1 || !w || !keep) return 0;
        const all = new Uint8Array(w.parts.reduce((n, b) => n + b.length, 0)); let o = 0;
        for (const b of w.parts) { all.set(b, o); o += b.length; }
        try { this.files.write(w.name, all); this.fileCache = null; return 1; } catch { return 0; }
      },
      js_file_read_at: (np, nl, off, p, l) => {
        const name = this.str(side(), np, nl);
        if (!this.fileCache || this.fileCache.name !== name) { const d = this.files.read(name); if (!d) return -1; this.fileCache = { name, d }; }
        const d = this.fileCache.d; if (off >= d.length) return 0;
        const n = Math.min(l, d.length - off); if (n) new Uint8Array(this.memView(side()), p, n).set(d.subarray(off, off + n)); return n;
      },
      js_file_size: (np, nl) => { const d = this.files.read(this.str(side(), np, nl)); return d ? d.length : -1; },

      // user files (captures, CSV, scripts): browser storage stands in for the flash file system
      js_file_write: (np, nl, p, l) => {
        try {
          this.files.write(this.str(side(), np, nl), new Uint8Array(this.memView(side()), p, l).slice()); return 1;
        } catch { return 0; }
      },
      js_file_read: (np, nl, p, l) => {
        const d = this.files.read(this.str(side(), np, nl)); if (!d) return -1;
        const n = Math.min(l, d.length); if (n) new Uint8Array(this.memView(side()), p, n).set(d.subarray(0, n)); return d.length;
      },
      js_file_list: (p, l) => {
        const t = enc.encode(this.files.list().map((f) => `${f.name}\t${f.size}\t${f.time}\n`).join(''));
        const n = Math.min(l, t.length); new Uint8Array(this.memView(side()), p, n).set(t.subarray(0, n)); return n;
      },
      js_file_entry: (i, np, nl, sp, tp) => {
        const f = this.files.list()[i]; if (!f) return 0;
        const name = enc.encode(f.name).subarray(0, nl - 1), m = new Uint8Array(this.memView(side()));
        m.set(name, np); m[np + name.length] = 0;
        const v = new DataView(this.memView(side())); v.setUint32(sp, f.size >>> 0, true); v.setUint32(tp, (f.time || 0) >>> 0, true);
        return 1;
      },
      js_file_delete: (np, nl) => { this.fileCache = null; return this.files.remove(this.str(side(), np, nl)) ? 1 : 0; },
      js_file_rename: (ap, al, bp, bl) => { this.fileCache = null; return this.files.rename(this.str(side(), ap, al), this.str(side(), bp, bl)) ? 1 : 0; },
      js_file_capacity: () => this.files.capacity,
    };
  }

  // ---------- RP2040 ----------
  fwEnv() {
    const side = () => this.fw;
    return {
      ...this.storageEnv(side),
      js_millis: this.millis,
      js_blit: (x, y, w, h, p) => { if (this.owner === 'rp2040') this.blitFrom(side(), x, y, w, h, p); },
      js_backlight: (l) => { this.backlight = l & 255; if (this.owner === 'rp2040') this.emit('backlight', this.backlight); },
      js_leds: (r, g) => { this.leds = { red: !!r, green: !!g }; this.emit('leds', this.leds); },
      js_log: (p, l) => this.log(this.str(side(), p, l), 'rp2040'),
    };
  }
  async startFw() {
    const env = this.fwEnv();
    if (this.fwMod) this.fw = await instantiate(this.fwMod, env, { log: (s) => this.log(s, 'rp2040'), tag: 'fw' });
    else { const ex = createBlankFw(env, { keys: this.keys }); this.fw = { exports: ex, memory: () => ex.memory }; }
    this.fwDead = false;
    this.callFw('fw_init');
    this.callFw('fw_welcome', 0);   // the intro, at a first start
    this.pushBattery();
    this.changed();
  }
  callFw(name, ...a) {
    if (this.fwDead || !this.fw) return;
    const f = this.fw.exports[name];
    if (!f) { if (!this.fw.warned?.[name]) { (this.fw.warned ||= {})[name] = 1; this.log(`fw export ${name} missing`); } return; }
    try { return f(...a); } catch (e) { this.fwDead = true; this.log(`RP2040 trapped in ${name}: ${e.message}`); console.error(e); this.changed(); }
  }
  async resetFw() {
    this.piPower(false, true);
    this.backlight = 0; this.emit('backlight', 0); this.clearScreen();
    await this.startFw();
    this.log('RP2040 reset');
  }

  // ---------- Pi ----------
  piPower(on, silent) {
    if (on === (this.pi !== 'off')) return;
    this.gen++;
    if (on) {
      this.pi = 'booting'; this.owner = 'pi'; this.bootAt = this.millis(); this.lx = null;
      this.clearScreen();                         // Pi side SWRESETs the panel; nothing drawn until the shell runs
      if (!silent) this.log(`PI_PWR_EN=1: Pi booting (${this.bootDelay ? this.bootDelay / 1000 + ' s' : 'instant'}), screen -> Pi`);
    } else {
      this.pi = 'off'; this.owner = 'rp2040'; this.lx = null; this.toPi.length = 0; this.toFw.length = 0;
      this.piParser.reset(); this.stopAsked = 0;
      if (!silent) { this.log('PI_PWR_EN=0: Pi off, screen -> RP2040'); this.later.push(() => this.calculatorBack()); }
    }
    this.changed();
  }
  lxEnv() {
    const side = () => this.lx;
    return {
      ...this.storageEnv(side),
      js_millis: this.millis,
      js_blit: (x, y, w, h, p) => { if (this.owner === 'pi' && this.lx) this.blitFrom(side(), x, y, w, h, p); },
      js_uart_tx: (b) => { b &= 255; this.piParser.push(b); this.toFw.push(b); },
      js_log: (p, l) => this.log(this.str(side(), p, l), 'linux'),
      js_poweroff: () => { for (let i = 0; i < 5; i++) this.services.stop(i); this.piHalted(); },
      js_job_start: (id, p, n) => this.services.start(id, dec.decode(new Uint8Array(this.memView(side()), p, n).slice())),
      js_job_read: (id, p, n) => { const r = this.services.read(id, n); if (typeof r === 'number') return r; new Uint8Array(this.memView(side()), p, r.length).set(r); return r.length; },
      js_job_write: (id, p, n) => this.services.write(id, new Uint8Array(this.memView(side()), p, n).slice()),
      js_job_stop: (id) => this.services.stop(id),
      js_camera_frame: (p, w, h) => { const f = this.services.frame(w, h); if (!f) return 0; new Uint16Array(this.memView(side()), p, w * h).set(f); return 1; },
    };
  }
  async bootLinux() {
    const gen = this.gen;
    this.pi = 'starting';
    let lx;
    try {
      if (this.lxMod) lx = await instantiate(this.lxMod, this.lxEnv(), { log: (s) => this.log(s, 'linux'), onExit: () => this.piHalted(), tag: 'linux' });
      else { const ex = createBlankLinux(this.lxEnv(), { keys: this.keys }); lx = { exports: ex, memory: () => ex.memory }; }
    } catch (e) { this.log('linux.wasm failed to start: ' + e.message); if (gen === this.gen) { this.pi = 'crashed'; this.changed(); } return; }
    if (gen !== this.gen) return;                  // power was cut while we were loading
    this.lx = lx; this.pi = 'running'; this.lxLast = this.millis();
    this.log('Pi running: Linux mode started');
    this.services.startCas();   // Giac loads meanwhile
    this.callLx('lx_init');
    this.changed();
  }
  callLx(name, ...a) {
    if (!this.lx) return;
    const f = this.lx.exports[name]; if (!f) return;
    try { return f(...a); } catch (e) {
      if (e instanceof WasiExit) return;
      this.log(`Linux side trapped in ${name}: ${e.message}`); console.error(e);
      this.lx = null; this.pi = 'crashed'; this.changed();
    }
  }
  // gpio-poweroff: the Pi has finished halting; tell the firmware it is safe to cut power
  piHalted() {
    if (this.pi === 'off' || this.pi === 'halted') return;
    this.pi = 'halted'; this.lxStopped = true; this.changed();
    this.log('Pi halted: gpio-poweroff line high');
    const gen = this.gen;
    setTimeout(() => { if (gen === this.gen) this.piPower(false); }, 300);
  }

  // What the board's own C code does around the calculator (firmware/rp2040/src/main.c and pi.c)
  sendToPi(type, payload) { for (const b of encodeFrame(type, payload)) { this.fwParser.push(b); this.toPi.push(b); } }
  sendBatteryToPi() {
    const b = this.batt, mv = Math.round(b.mv);
    this.sendToPi(TYPE.BATT, [Math.round(b.pct), mv & 255, mv >> 8, (b.usb ? 1 : 0) | (this.charging ? 2 : 0) | (b.usb && b.pct >= 100 ? 4 : 0)]);
  }
  memoryImage() { return localStorage.getItem('octiq.store.1'); }
  startLinux() {
    if (this.batt.mv < (this.batt.usb ? 3200 : 3450)) { this.log('Battery too low for Linux'); return; }
    this.releaseKeys();
    this.callFw('fw_persist', 1);
    this.before = this.memoryImage(); this.iiArmed = false;
    this.piPower(true);
  }
  stopLinux(reason) {                             // PWR; one sent while Linux is still starting goes out at its HELLO
    if (this.pi === 'halted' || this.pi === 'crashed') { this.piPower(false); return; }
    if (this.pi === 'running') this.sendToPi(TYPE.PWR, [reason]); else this.stopAsked = reason;
  }
  // The screen is the calculator's again. Linux mode worked on the same main memory: if it changed, read it (a restart)
  async calculatorBack() {
    this.emit('backlight', this.backlight);
    if (this.memoryImage() === this.before) { this.callFw('fw_redraw'); this.pushBattery(); return; }
    await this.startFw();
  }
  releaseKeys() { for (const c of [...(this.held ||= new Set())]) this.key(c, false); }

  onFrame(dir, f) {
    if (dir === 'rp>pi' && f.ok && f.type === TYPE.PWR && this.pi === 'running') { this.pi = 'halting'; this.changed(); }
    if (dir === 'pi>rp' && f.ok && f.type === TYPE.BL) this.emit('backlight', f.payload[0]);
    if (dir === 'pi>rp' && f.ok && f.type === TYPE.HELLO) {
      this.sendToPi(TYPE.HELLO, [1, 0]); this.sendBatteryToPi();
      if (this.stopAsked) { const r = this.stopAsked; this.stopAsked = 0; this.later.push(() => this.stopLinux(r)); }
    }
    this.emit('frame', { dir, f, t: this.millis(), dropped: dir === 'rp>pi' && !this.lx });
  }

  // ---------- main loop ----------
  tick() {
    const run = this.later.splice(0); for (const fn of run) fn();
    this.toFw.length = 0;                          // the frames were read in onFrame
    if (this.owner === 'rp2040') this.callFw('fw_tick');
    const now = this.millis();
    if (this.pi === 'booting' && now - this.bootAt >= this.bootDelay) this.bootLinux();
    if (this.lx && (this.pi === 'running' || this.pi === 'halting')) {
      const bytes = this.toPi.splice(0); for (const b of bytes) this.callLx('lx_uart_rx', b);
      const dt = now - this.lxLast; this.lxLast = now;
      this.callLx('lx_tick', dt);
    } else if (this.pi !== 'running') this.toPi.length = 0;
    if (this.autoBatt && now - (this.battAt || 0) > 1000) this.driftBattery(now);
  }

  // ---------- inputs ----------
  key(code, down) {
    const held = (this.held ||= new Set());
    if (!down && !held.has(code)) return;         // its press went to the other side
    if (down) held.add(code); else held.delete(code);
    if (this.owner === 'rp2040') { this.callFw('fw_key', code, down ? 1 : 0); return; }
    const II = 32, AC = 0;
    if (down && code === AC && this.iiArmed) { this.iiArmed = false; held.delete(code); this.stopLinux(3); return; }
    if (down) this.iiArmed = code === II && !this.iiArmed;
    this.sendToPi(TYPE.KEY, [code, down ? 1 : 0, 0]);
  }
  encoder(d) { if (this.owner === 'rp2040') this.callFw('fw_encoder', d); else this.sendToPi(TYPE.ENC, [d & 255]); }
  // press: Linux on, or asked to shut down; held for 4 s: its power is cut
  powerButton(down) {
    if (down) {
      this.sideHeld = false;
      this.sideTimer = setTimeout(() => { this.sideHeld = true; if (this.pi !== 'off') { this.log('Held for 4 s: power cut'); this.piPower(false); } }, 4000);
      this.sideDown = true; return;
    }
    if (!this.sideDown) return;
    this.sideDown = false; clearTimeout(this.sideTimer);
    if (this.sideHeld) return;
    if (this.pi === 'off') this.startLinux(); else this.stopLinux(1);
  }
  setBattery({ pct = this.batt.pct, mv, usb = this.batt.usb }) {
    this.batt = { pct: Math.max(0, Math.min(100, pct)), usb, mv: mv ?? pctToMv(pct) + (usb && pct < 100 ? 60 : 0) };
    this.pushBattery(); this.changed();
  }
  get charging() { return this.batt.usb && this.batt.pct < 100; }
  pushBattery() { const b = this.batt; this.callFw('fw_set_battery', Math.round(b.pct), b.mv, b.usb ? 1 : 0, this.charging ? 1 : 0); if (this.pi === 'running') this.sendBatteryToPi(); }
  driftBattery(now) {
    this.battAt = now; this._pf ??= this.batt.pct;
    const draw = this.pi === 'off' ? 0.01 : 0.15;
    this._pf = Math.max(0, Math.min(100, this._pf + (this.batt.usb ? 0.5 : -draw)));
    if (Math.round(this._pf) !== Math.round(this.batt.pct)) this.setBattery({ pct: Math.round(this._pf) });
  }
  // test hook: inject a raw frame into either side
  inject(dir, bytes) {
    if (dir === 'pi>rp') for (const b of bytes) { this.piParser.push(b); this.toFw.push(b); }
    else for (const b of bytes) { this.fwParser.push(b); this.toPi.push(b); }
  }
}
