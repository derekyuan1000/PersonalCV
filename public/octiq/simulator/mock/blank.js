// Empty slots: what the simulator runs when you haven't loaded your own fw.wasm / linux.wasm.
// They are test benches, not product software: they show which key, dial or button you pressed,
// the battery and link state, so you can check the simulator and your wiring before your code exists.
// Same exports/imports as docs/INTERFACE.md, so they can be swapped for real modules at any time.
import { Gfx, C, W, H, makeHeap } from './gfx.js';
import { encodeFrame, FrameParser, TYPE } from '../js/uart.js';

function legendOf(keys, code) {
  const k = keys.find((k) => k.row * 9 + k.col === code);
  return k ? k.main : '?';
}

function header(g, title, right) {
  g.rect(0, 0, W, H, C.bg).rect(0, 0, W, 22, C.panel).rect(0, 22, W, 1, C.line);
  g.font(12, 700).text(title, 8, 5, C.ink);
  if (right) g.font(12, 400).text(right, W - 8, 5, C.sub, 'right');
}

function slotCard(g, y, lines) {
  g.rect(8, y, W - 16, 58, C.white).rect(8, y, 3, 58, C.coral);
  g.font(13, 700).text(lines[0], 20, y + 8, C.ink);
  g.font(11, 400).text(lines[1], 20, y + 28, C.sub).text(lines[2] || '', 20, y + 42, C.sub);
}

// ---------------- RP2040 slot ----------------
export function createBlankFw(env, { keys }) {
  const memory = new WebAssembly.Memory({ initial: 4, maximum: 16 });
  const alloc = makeHeap(memory, 1024);
  const g = new Gfx(memory, alloc(W * H * 2), env.js_blit);
  const st = { last: null, enc: 0, pwr: false, batt: null, piOn: false, halted: false, dirty: true, down: new Set() };
  const tx = (type, payload) => { for (const b of encodeFrame(type, payload)) env.js_uart_tx(b); };

  function draw() {
    const b = st.batt;
    header(g, 'RP2040 slot', b ? `${b.pct}%${b.usb ? ' USB' : ''}` : '');
    slotCard(g, 30, ['No firmware loaded', 'Load your fw.wasm from the panel,', 'or drop it onto the page.']);
    g.font(12, 700).text('Key tester', 8, 98, C.ink);
    g.rect(8, 116, W - 16, 74, C.white);
    if (st.last) {
      const { code, down } = st.last;
      g.font(22, 700).text(legendOf(keys, code), 20, 124, down ? C.cobalt : C.ink);
      g.font(11, 400).text(`code ${code}   row ${Math.floor(code / 9)}   col ${code % 9}   ${down ? 'down' : 'up'}`, 20, 158, C.sub);
    } else g.font(11, 400).text('Press any key, turn the dial or use the side button.', 20, 146, C.sub);
    g.font(11, 400)
      .text(`dial ${st.enc >= 0 ? '+' : ''}${st.enc}`, 8, 200, C.ink)
      .text(`side button ${st.pwr ? 'down' : 'up'}`, 110, 200, C.ink)
      .text(`Pi ${st.piOn ? (st.halted ? 'halted' : 'on') : 'off'}`, W - 8, 200, C.ink, 'right');
    g.font(10, 400).text('Side button powers the Pi on/off so you can test linux.wasm alone.', 8, 222, C.sub);
    g.flush(); st.dirty = false;
  }

  const ex = {
    memory,
    fw_init() { env.js_backlight(200); env.js_leds(0, 0); st.dirty = true; },
    fw_tick() { if (st.dirty && !st.piOn) draw(); },
    fw_key(code, down) {
      st.last = { code, down: !!down }; st.dirty = true;
      if (st.piOn) tx(TYPE.KEY, [code & 255, down ? 1 : 0, 0]);   // raw keys to the Pi, no layer logic
    },
    fw_encoder(d) { st.enc += d; st.dirty = true; if (st.piOn) tx(TYPE.ENC, [d & 255]); },
    fw_power_button(down) {
      st.pwr = !!down; st.dirty = true;
      if (down) return;
      st.piOn = !st.piOn; st.halted = false;
      env.js_pi_power(st.piOn ? 1 : 0);
      if (st.piOn && st.batt) ex.fw_set_battery(st.batt.pct, st.batt.mv, st.batt.usb, st.batt.charging);
    },
    fw_uart_rx() {},
    fw_set_battery(pct, mv, usb, charging) {
      st.batt = { pct, mv, usb, charging }; st.dirty = true;
      env.js_leds(usb && charging ? 1 : 0, usb && !charging ? 1 : 0);
      if (st.piOn) tx(TYPE.BATT, [pct & 255, mv & 255, (mv >> 8) & 255, (usb ? 1 : 0) | (charging ? 2 : 0) | (usb && !charging ? 4 : 0)]);
    },
    fw_pi_halted(h) { st.halted = !!h; if (h && st.piOn) { st.piOn = false; env.js_pi_power(0); } st.dirty = true; },
  };
  return ex;
}

// ---------------- Pi slot ----------------
export function createBlankLinux(env, { keys }) {
  const memory = new WebAssembly.Memory({ initial: 4, maximum: 16 });
  const alloc = makeHeap(memory, 1024);
  const g = new Gfx(memory, alloc(W * H * 2), env.js_blit);
  const st = { frames: [], dirty: true, t: 0 };
  const parser = new FrameParser((f) => {
    let s;
    if (!f.ok) s = 'bad CRC';
    else if (f.type === TYPE.KEY) s = `KEY ${legendOf(keys, f.payload[0])} ${f.payload[1] ? 'down' : 'up'}`;
    else if (f.type === TYPE.ENC) s = `ENC ${(f.payload[0] << 24) >> 24}`;
    else if (f.type === TYPE.BATT) s = `BATT ${f.payload[0]}%`;
    else s = `type 0x${f.type.toString(16)}`;
    st.frames.unshift(s); st.frames.length = Math.min(st.frames.length, 6); st.dirty = true;
  }, () => {});

  function draw() {
    header(g, 'Pi slot', 'Linux');
    slotCard(g, 30, ['No linux.wasm loaded', 'Load your linux.wasm from the panel,', 'or drop it onto the page.']);
    g.font(12, 700).text('Frames from the RP2040', 8, 98, C.ink);
    g.rect(8, 116, W - 16, 100, C.white);
    st.frames.forEach((s, i) => g.font(11, 400).text(s, 20, 122 + i * 15, i ? C.sub : C.ink));
    if (!st.frames.length) g.font(11, 400).text('Press keys: they arrive here as KEY frames.', 20, 160, C.sub);
    g.font(10, 400).text('Side button again turns the Pi off.', 8, 222, C.sub);
    g.flush(); st.dirty = false;
  }
  return {
    memory,
    lx_init() { st.dirty = true; },
    lx_tick() { if (st.dirty) draw(); },
    lx_uart_rx(b) { parser.push(b & 255); },
  };
}
