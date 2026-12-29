import { Sim } from './sim.js';
import { buildFace, KeyCtl } from './face.js';
import { buildPanel } from './panel.js';
import { attachKeyboard } from './keyboard.js';

async function main() {
  const q = new URLSearchParams(location.search);
  const mock = (q.get('mock') || '').split(',');
  const force = { fw: mock.includes('fw') || mock.includes('all'), linux: mock.includes('linux') || mock.includes('all') };

  const [geo, keymap] = await Promise.all(['assets/keys.json', 'assets/keymap.json'].map((u) => fetch(u).then((r) => r.json())));
  try { await document.fonts.load('400 12px "JetBrains Mono"'); await document.fonts.load('700 12px "JetBrains Mono"'); } catch {}

  const faceRoot = document.getElementById('face');
  const canvas = document.createElement('canvas');       // replaced by the face's own canvas below
  let face;
  const sim = new Sim({ keys: keymap.keys, canvas, force });
  const keyctl = new KeyCtl(sim);
  face = buildFace(faceRoot, { geo, keymap, keyctl, sim });
  sim.canvas = face.canvas; sim.ctx = face.canvas.getContext('2d');
  face.setBacklight(0);

  const panel = buildPanel(document.getElementById('panelBody'), { sim, face, keymap });
  attachKeyboard({ keymap, keyctl, sim, onPowerBtn: (d) => { sim.powerButton(d); face.setPowerBtn(d); } });

  const det = document.getElementById('panel');
  const wide = matchMedia('(min-width: 900px)');
  const syncPanel = () => { if (wide.matches) det.open = true; };
  wide.addEventListener('change', syncPanel); syncPanel();

  await sim.load();
  panel.refresh();
  const badge = () => { document.getElementById('badge').textContent = `RP2040: ${sim.fwKind} · Pi: ${sim.lxKind}`; };
  badge(); sim.addEventListener('state', badge);
  // drop a .wasm anywhere on the page: names containing "linux" go to the Pi slot, others to the RP2040 slot
  addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
  addEventListener('dragleave', () => document.body.classList.remove('dropping'));
  addEventListener('drop', async (e) => {
    e.preventDefault(); document.body.classList.remove('dropping');
    for (const f of e.dataTransfer.files) if (/\.wasm$/i.test(f.name)) await panel.loadFile(f, /linux/i.test(f.name) ? 'lx' : 'fw');
  });
  // hooks for tests and the console
  window.octiq = { sim, keyctl, face, keymap };
}
main().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<pre class="fatal">${String(e.stack || e)}</pre>`); });
