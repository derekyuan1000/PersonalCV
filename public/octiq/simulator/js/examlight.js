// How the exam version's light would look: the calculator's top bar in magenta, with a flashing EXAM.
// Drawn by this page over the picture. It locks nothing, and the calculator's software knows nothing about it.
const COLOUR = [200, 0, 130], BAR = 18, W = 28, H = 14;
const WORD = Uint8Array.from(atob('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMz9/Pz8OyT1IQAD11EAAEH/cwAAACT3mABr8gDMRAAAAAAAl50AX8UAAACB07QAAAAk0tEAtbkAzEQAAAAAABjwKN06AAAAwmnxAwAAJN6nN8KqAMxEAAAAAAAAhd+uAAAACfgV4jUAACTjWsR8sADM/fz8zAAAACP/WAAAAETZAKd1AAAk5hH4LbMAzEQAAAAAAACTys4BAACFngBstgAAJOgAAAC0AMxEAAAAAAAl6RLTWwAAxvbw8vIEACToAAAAtADMRAAAAAAAr3kAT98HDPohAAHoNwAk6AAAALQAzP38/Pw7PecKAADHckjYAAAAoHcAJOgAAAC0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), (c) => c.charCodeAt(0));   // EXAM, how dark each pixel is

export function examLight(sim) {
  let on = false;
  setInterval(() => { if (on) sim.dirty = true; }, 100);
  sim.overlay = (ctx, img) => {
    if (!on || sim.owner !== 'rp2040') return;
    const d = img.data, at = (x, y) => (y * 320 + x) * 4;
    // only where there is a top bar: it ends in a grey line
    for (const x of [0, 160, 319]) { const p = at(x, BAR - 1); if (Math.abs(d[p] - 170) > 12 || Math.abs(d[p + 1] - 179) > 12) return; }
    const out = ctx.createImageData(320, BAR), o = out.data, paper = d[at(200, 0) + 1];
    const put = (x, y, k) => { const p = at(x, y); for (let c = 0; c < 3; c++) o[p + c] = COLOUR[c] + (255 - COLOUR[c]) * k; o[p + 3] = 255; };
    const ink = (x, y) => (y === BAR - 1 ? 0 : Math.max(0, Math.min(1, 1.15 * (paper - d[at(x, y) + 1]) / (paper - 85))));
    for (let y = 0; y < BAR; y++) for (let x = 0; x < 320; x++) put(x, y, ink(x, y));
    if (performance.now() % 1500 < 1000) {   // left of the battery, and of the II and III signs when they show
      let x = 262, clear = 0;
      while (x > 60 && clear < 9) { let any = false; for (let y = 0; y < BAR - 1; y++) any ||= ink(x, y) > 0.1; clear = any ? 0 : clear + 1; x--; }
      x -= W; for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = WORD[j * W + i] / 255; if (k) put(x + i, 1 + j, k); }
    }
    ctx.putImageData(out, 0, 0);
  };
  return (v) => { on = v; sim.dirty = true; };
}
