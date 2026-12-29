// PC keyboard -> calculator keys.
// Letters go through the Ⅲ (letters) layer: the coral Ⅲ key acts as one-shot letters in calculator mode
// (its coral colour matches the printed alpha letters). See README "PC keyboard".
const BY_KEY = {
  '0': 'N0', '1': 'N1', '2': 'N2', '3': 'N3', '4': 'N4', '5': 'N5', '6': 'N6', '7': 'N7', '8': 'N8', '9': 'N9',
  '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '.': 'DOT', '(': 'PI', ')': 'E', ',': 'NEG', '^': 'POW',
  'Enter': 'EQ', '=': 'EQ', 'Backspace': 'DEL', 'Delete': 'AC', 'Escape': 'R2_ALPHA', 'Home': 'R2_HOME',
  'ArrowUp': 'UP', 'ArrowDown': 'DOWN', 'ArrowLeft': 'LEFT', 'ArrowRight': 'RIGHT', ' ': 'OK', 'Tab': 'GRAPH',
  'F1': 'FK1', 'F2': 'FK2', 'F3': 'FK3', 'F4': 'FK4', 'F5': 'FK5', 'F6': 'FK6',
  'F7': 'R2_ESC', 'F8': 'R2_TAB', 'F9': 'R2_CTRL', 'F10': 'R2_ALT',
};
export const ALPHA_PREFIX = 'Y=';          // face id of the Ⅲ key
const SUPER = 'SHIFT';

export const KEY_HELP = [
  ['0-9 + - * / . ( ) , ^', 'same keys'], ['Enter or =', 'EXE'], ['Backspace', 'DEL'], ['Delete', 'AC/ON'],
  ['Esc', 'EXIT'], ['Home', 'MENU'], ['Arrows / Space', 'd-pad / OK'], ['Tab', 'X,θ,T'],
  ['F1-F6', 'F1-F6'], ['F7 F8 F9 F10', 'OPTN VARS GRAPH TABLE'], ['a-z', 'Ⅲ + letter key'],
  ['Shift (tap alone)', 'Ⅱ'], ['Ctrl or Alt (tap alone)', 'Ⅲ'], ['PgUp / PgDn, wheel on dial', 'scroll dial'],
  ['End (hold 4 s = force off)', 'side power button'],
];

export function attachKeyboard({ keymap, keyctl, sim, onPowerBtn, active = () => true }) {
  const code = {}; const alphaOf = {};
  for (const k of keymap.keys) { code[k.face_id] = k.row * 9 + k.col; if (/^[A-Z]$/.test(k.alpha)) alphaOf[k.alpha.toLowerCase()] = k.face_id; }
  let lone = null;           // modifier pressed with nothing else
  const busy = (e) => { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable); };

  window.addEventListener('keydown', (e) => {
    if (!active() || busy(e) || e.metaKey) return;
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt') { if (!e.repeat) lone = e.key; return; }
    if (e.ctrlKey || e.altKey) return;                       // leave browser shortcuts alone
    lone = null;
    if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); sim.encoder(e.key === 'PageDown' ? 1 : -1); return; }
    if (e.key === 'End') { e.preventDefault(); if (!e.repeat) onPowerBtn(true); return; }
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const id = BY_KEY[e.key] || (alphaOf[k] && !BY_KEY[e.key] ? alphaOf[k] : null);
    if (!id) return;
    e.preventDefault();
    if (e.repeat) return;                                     // the firmware does its own auto-repeat
    const c = code[id], src = 'kb:' + e.code;
    if (!BY_KEY[e.key] && alphaOf[k]) keyctl.queue(() => keyctl.tap(code[ALPHA_PREFIX]));
    keyctl.queue(() => keyctl.down(c, src));
    held.set(e.code, c);
  });
  const held = new Map();
  window.addEventListener('keyup', (e) => {
    if (e.key === 'End') { onPowerBtn(false); return; }
    if (lone && e.key === lone) {
      const id = lone === 'Shift' ? SUPER : ALPHA_PREFIX; lone = null;
      if (active() && !busy(e)) keyctl.queue(() => keyctl.tap(code[id]));
      return;
    }
    const c = held.get(e.code); if (c === undefined) return;
    held.delete(e.code);
    keyctl.queue(() => keyctl.up(c, 'kb:' + e.code));
  });
  window.addEventListener('blur', () => { held.clear(); lone = null; keyctl.releaseAll(); onPowerBtn(false); });
}
