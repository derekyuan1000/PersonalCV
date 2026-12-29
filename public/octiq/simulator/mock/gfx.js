// Shared by the mocks: draw with a 2D canvas, convert to RGB565 into the mock's own
// WebAssembly.Memory, then hand the pointer to js_blit exactly as real wasm code would.
export const W = 320, H = 240;
export const C = {
  bg: '#f1f3f5', panel: '#d9dee4', line: '#aab3bd', ink: '#1f2933', sub: '#55677a',
  cobalt: '#2f6fdb', coral: '#e5534b', dark: '#4b5563', white: '#ffffff',
};
export const FONT = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';

export class Gfx {
  constructor(memory, fbPtr, blit) {
    this.mem = memory; this.ptr = fbPtr; this.blit = blit;
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    this.ctx = cv.getContext('2d', { willReadFrequently: true });
    this.ctx.textBaseline = 'top';
  }
  font(px, weight = 400) { this.ctx.font = `${weight} ${px}px ${FONT}`; return this; }
  rect(x, y, w, h, c) { this.ctx.fillStyle = c; this.ctx.fillRect(x, y, w, h); return this; }
  text(s, x, y, c = C.ink, align = 'left') { const g = this.ctx; g.fillStyle = c; g.textAlign = align; g.fillText(s, x, y); return this; }
  width(s) { return this.ctx.measureText(s).width; }
  // push region to the "panel" (RGB565 little-endian, row-major, w*h)
  flush(x = 0, y = 0, w = W, h = H) {
    const px = this.ctx.getImageData(x, y, w, h).data;
    const out = new Uint16Array(this.mem.buffer, this.ptr, w * h);
    for (let i = 0, j = 0; i < out.length; i++, j += 4)
      out[i] = ((px[j] & 0xF8) << 8) | ((px[j + 1] & 0xFC) << 3) | (px[j + 2] >> 3);
    this.blit(x, y, w, h, this.ptr);
  }
}

// little bump allocator inside a mock's memory
export function makeHeap(memory, start) {
  let top = start;
  return (n) => { top = (top + 7) & ~7; const p = top; top += n; if (top > memory.buffer.byteLength) memory.grow(Math.ceil((top - memory.buffer.byteLength) / 65536)); return p; };
}

export function writeStr(memory, ptr, s) { const b = new TextEncoder().encode(s); new Uint8Array(memory.buffer, ptr, b.length).set(b); return b.length; }
