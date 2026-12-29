// RP2040 <-> Pi UART framing (docs/INTERFACE.md):
//   0xA5, type, len, payload[len], crc8   (CRC-8/MAXIM over type, len, payload)

export const SYNC = 0xA5;
export const TYPES = { 0x01: 'KEY', 0x02: 'ENC', 0x03: 'BATT', 0x04: 'PWR', 0x05: 'BL', 0x06: 'HELLO', 0x07: 'CALC', 0x7F: 'LOG' };
export const TYPE = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, +k]));
const LAYERS = ['normal', 'Ⅱ', 'Ⅲ', 'LINUX'];
const PWR_REASONS = { 1: 'button', 2: 'low battery', 3: 'AC/ON-off' };

// CRC-8/MAXIM (Dallas 1-Wire): poly 0x31 reflected (0x8C), init 0, no final xor. check("123456789") = 0xA1
export function crc8(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8C : crc >>> 1;
  }
  return crc;
}

export function encodeFrame(type, payload = []) {
  const p = Array.from(payload);
  if (p.length > 255) throw new Error('payload too long');
  const body = [type, p.length, ...p];
  return Uint8Array.from([SYNC, ...body, crc8(body)]);
}

export const utf8 = new TextEncoder();
const dec = new TextDecoder();

// Byte-at-a-time parser. onFrame({type, payload, ok, crc, calc}), onJunk(byte)
export class FrameParser {
  constructor(onFrame, onJunk) { this.onFrame = onFrame; this.onJunk = onJunk || (() => {}); this.reset(); }
  reset() { this.st = 0; this.buf = []; this.need = 0; }
  push(b) {
    switch (this.st) {
      case 0: if (b === SYNC) { this.st = 1; this.buf = []; } else this.onJunk(b); break;
      case 1: this.buf.push(b); this.st = 2; break;                                   // type
      case 2: this.buf.push(b); this.need = b; this.st = b ? 3 : 4; break;            // len
      case 3: this.buf.push(b); if (--this.need === 0) this.st = 4; break;            // payload
      case 4: {
        const calc = crc8(this.buf);
        this.onFrame({ type: this.buf[0], payload: Uint8Array.from(this.buf.slice(2)), ok: calc === b, crc: b, calc });
        this.reset();
        break;
      }
    }
  }
}

// Human-readable payload. keyName(code) -> string
export function describe(f, keyName = (c) => String(c)) {
  const p = f.payload, t = TYPES[f.type] || `0x${f.type.toString(16).padStart(2, '0')}`;
  let s = '';
  try {
    switch (f.type) {
      case 0x01: s = `${keyName(p[0])} ${p[1] ? 'down' : 'up'} layer=${LAYERS[p[2]] ?? p[2]}`; break;
      case 0x02: s = `delta ${(p[0] << 24) >> 24 > 0 ? '+' : ''}${(p[0] << 24) >> 24}`; break;
      case 0x03: s = `${p[0]}% ${p[1] | (p[2] << 8)} mV${p[3] & 1 ? ' usb' : ''}${p[3] & 2 ? ' charging' : ''}${p[3] & 4 ? ' full' : ''}`; break;
      case 0x04: s = `reason ${p[0]} (${PWR_REASONS[p[0]] || '?'})`; break;
      case 0x05: s = `level ${p[0]}`; break;
      case 0x06: s = `version ${p[0] | (p[1] << 8)}`; break;
      case 0x07: case 0x7F: s = JSON.stringify(dec.decode(p)); break;
      default: s = Array.from(p, (x) => x.toString(16).padStart(2, '0')).join(' ');
    }
  } catch { s = '(malformed)'; }
  return { name: t, text: s };
}
