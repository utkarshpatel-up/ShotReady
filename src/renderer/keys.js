// Keyboard shortcuts: what each key does, the defaults, and the editor (drawn like a keyboard, as in
// an editing app). A shortcut is a physical key (KeyboardEvent.code, so it is the same key whatever
// the keyboard language) with Ctrl, Alt and Shift: "Ctrl+KeyW", "Shift+F1", "Numpad3".
// Two scopes: Always, and While a camera menu is open. A menu shortcut wins while a menu is open, so
// the same key can do both (W: ISO up, or up in the menu). Within one scope a key does one thing.

export const SCOPES = { app: 'Always', menu: 'While a camera menu is open' };

const pick = (n) => ({ id: `pick${n}`, group: 'Pick a camera', name: `Pick the camera on label ${n}`, scope: 'app', keys: [`Numpad${n}`] });
export const ACTIONS = [
  { id: 'isoUp', group: 'Camera', name: 'ISO up', scope: 'app', keys: ['KeyW'] },
  { id: 'isoDown', group: 'Camera', name: 'ISO down', scope: 'app', keys: ['KeyS'] },
  { id: 'kelvinUp', group: 'Camera', name: 'Kelvin up', scope: 'app', keys: ['KeyD'] },
  { id: 'kelvinDown', group: 'Camera', name: 'Kelvin down', scope: 'app', keys: ['KeyA'] },
  { id: 'baseIsoUp', group: 'Camera', name: 'Base ISO up', scope: 'app', keys: ['Ctrl+KeyW'] },
  { id: 'baseIsoDown', group: 'Camera', name: 'Base ISO down', scope: 'app', keys: ['Ctrl+KeyS'] },
  { id: 'menuOpen', group: 'Camera menu', name: 'Open the camera menu', scope: 'app', keys: ['KeyM'] },
  { id: 'menuUp', group: 'Camera menu', name: 'Menu: up', scope: 'menu', keys: ['KeyW'], repeat: true },
  { id: 'menuDown', group: 'Camera menu', name: 'Menu: down', scope: 'menu', keys: ['KeyS'], repeat: true },
  { id: 'menuLeft', group: 'Camera menu', name: 'Menu: left', scope: 'menu', keys: ['KeyA'], repeat: true },
  { id: 'menuRight', group: 'Camera menu', name: 'Menu: right', scope: 'menu', keys: ['KeyD'], repeat: true },
  { id: 'menuEnter', group: 'Camera menu', name: 'Menu: select', scope: 'menu', keys: ['Space'] },
  { id: 'menuBack', group: 'Camera menu', name: 'Menu: back a level', scope: 'menu', keys: ['KeyQ'] },
  { id: 'menuEscape', group: 'Camera menu', name: 'Menu: back, display off at the top', scope: 'menu', keys: ['Escape'] },
  { id: 'mp1Preview', group: 'Switcher', name: 'Media Player 1 to preview', scope: 'app', keys: ['F1'] },
  { id: 'mp2Preview', group: 'Switcher', name: 'Media Player 2 to preview', scope: 'app', keys: ['F2'] },
  { id: 'mp1Program', group: 'Switcher', name: 'Media Player 1 cut to program', scope: 'app', keys: ['Shift+F1'] },
  { id: 'mp2Program', group: 'Switcher', name: 'Media Player 2 cut to program', scope: 'app', keys: ['Shift+F2'] },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(pick),
  { id: 'pick0', group: 'Pick a camera', name: 'Let the camera go (Mixer: back to preview)', scope: 'app', keys: ['Numpad0'] },
];
export const ACTION = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
export const MAX_KEYS = 4; // shortcuts per command

// Keys that cannot be given a job: modifiers, toggles and the Windows keys.
export const UNASSIGNABLE = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'ContextMenu', 'CapsLock', 'NumLock', 'Tab', 'ScrollLock', 'Pause', 'PrintScreen']);
// Shortcuts held by Windows or by ShotReady itself, from any app.
export const RESERVED = { 'Alt+F4': 'Windows: close the window', 'Ctrl+Shift+F12': 'Video out: screen output off, from any app' };

const MODS = ['Ctrl', 'Alt', 'Shift'];
const COMBO = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Za-z0-9]{1,20})$/;
export const isCombo = (s) => typeof s === 'string' && COMBO.test(s) && !UNASSIGNABLE.has(COMBO.exec(s)[4]);
export const splitCombo = (s) => { const m = COMBO.exec(s); return { ctrl: !!m[1], alt: !!m[2], shift: !!m[3], code: m[4] }; };
export const makeCombo = ({ ctrl, alt, shift }, code) => `${ctrl ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${code}`;
// The shortcut a key press is, or null (a modifier alone, or the Windows key held).
export function comboOf(e) {
  if (e.metaKey || !e.code || UNASSIGNABLE.has(e.code)) return null;
  return makeCombo({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }, e.code);
}

export const defaultKeymap = () => Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.keys]]));

// A saved keymap made whole: unknown commands and bad shortcuts dropped, commands it does not
// mention (new in a later version) on their default keys, unless those keys are taken in its scope.
export function resolveKeymap(saved) {
  const map = {};
  const taken = { app: new Set(), menu: new Set() };
  const own = saved && typeof saved === 'object' ? saved : {};
  for (const a of ACTIONS) {
    if (!Array.isArray(own[a.id])) continue;
    map[a.id] = [...new Set(own[a.id].filter((c) => isCombo(c) && !RESERVED[c] && !taken[a.scope].has(c)))].slice(0, MAX_KEYS);
    for (const c of map[a.id]) taken[a.scope].add(c);
  }
  for (const a of ACTIONS) if (!map[a.id]) map[a.id] = a.keys.filter((c) => !taken[a.scope].has(c));
  return map;
}

// Shortcut to command, per scope, for the key handler.
export function indexKeymap(map) {
  const index = { app: new Map(), menu: new Map() };
  for (const a of ACTIONS) for (const c of map[a.id] || []) index[a.scope].set(c, a.id);
  return index;
}

// The other commands in the same scope already on a shortcut.
export const clashes = (map, id, combo) => ACTIONS.filter((a) => a.id !== id && a.scope === ACTION[id].scope && (map[a.id] || []).includes(combo)).map((a) => a.id);

export function sameKeymap(a, b) {
  return ACTIONS.every((x) => JSON.stringify([...(a[x.id] || [])].sort()) === JSON.stringify([...(b[x.id] || [])].sort()));
}

// ---------- names of keys ----------
const NAMES = {
  Escape: 'Esc', Backquote: '`', Minus: '-', Equal: '=', Backspace: 'Backspace', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Enter: 'Enter', Comma: ',', Period: '.', Slash: '/', Space: 'Space', Insert: 'Ins', Delete: 'Del',
  Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  NumpadDivide: 'Num /', NumpadMultiply: 'Num *', NumpadSubtract: 'Num -', NumpadAdd: 'Num +', NumpadEnter: 'Num Enter', NumpadDecimal: 'Num .',
  ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt', MetaLeft: 'Win', MetaRight: 'Win',
  ContextMenu: 'Menu', CapsLock: 'Caps Lock', NumLock: 'Num Lock', Tab: 'Tab',
};
let layout = null; // what the keyboard's language prints on each key, when Chromium can tell
export function useLayout(map) { layout = map; }
export function keyName(code) {
  const own = layout?.get?.(code);
  if (own && /^(Key|Digit)/.test(code)) return own.toUpperCase();
  if (own && NAMES[code] && NAMES[code].length === 1) return own;
  if (NAMES[code]) return NAMES[code];
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit([0-9])$/.exec(code))) return m[1];
  if ((m = /^Numpad([0-9])$/.exec(code))) return `Num ${m[1]}`;
  return code;
}
export function comboName(combo) {
  const { ctrl, alt, shift, code } = splitCombo(combo);
  return [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', keyName(code)].filter(Boolean).join('+');
}
// The first shortcut of a command, for hints: "W", or "no key".
export const keysOf = (map, id) => (map[id] || []).map(comboName);
export const keyOf = (map, id) => keysOf(map, id)[0] || 'no key';

// ---------- the keyboard drawing ----------
// A full-size keyboard (US positions), in key widths: [code, x, y, width, height].
const R = [0, 1.3, 2.3, 3.3, 4.3, 5.3];
const row = (y, x, codes) => codes.map((c, i) => [c, x + i, y, 1, 1]);
export const BOARD = [
  ['Escape', 0, R[0], 1, 1], ...row(R[0], 2, ['F1', 'F2', 'F3', 'F4']), ...row(R[0], 6.5, ['F5', 'F6', 'F7', 'F8']), ...row(R[0], 11, ['F9', 'F10', 'F11', 'F12']),
  ...row(R[0], 15.25, ['PrintScreen', 'ScrollLock', 'Pause']),
  ...row(R[1], 0, ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal']), ['Backspace', 13, R[1], 2, 1],
  ['Tab', 0, R[2], 1.5, 1], ...row(R[2], 1.5, ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight']), ['Backslash', 13.5, R[2], 1.5, 1],
  ['CapsLock', 0, R[3], 1.75, 1], ...row(R[3], 1.75, ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote']), ['Enter', 12.75, R[3], 2.25, 1],
  ['ShiftLeft', 0, R[4], 2.25, 1], ...row(R[4], 2.25, ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash']), ['ShiftRight', 12.25, R[4], 2.75, 1],
  ['ControlLeft', 0, R[5], 1.25, 1], ['MetaLeft', 1.25, R[5], 1.25, 1], ['AltLeft', 2.5, R[5], 1.25, 1], ['Space', 3.75, R[5], 6.25, 1],
  ['AltRight', 10, R[5], 1.25, 1], ['MetaRight', 11.25, R[5], 1.25, 1], ['ContextMenu', 12.5, R[5], 1.25, 1], ['ControlRight', 13.75, R[5], 1.25, 1],
  ...row(R[1], 15.25, ['Insert', 'Home', 'PageUp']), ...row(R[2], 15.25, ['Delete', 'End', 'PageDown']),
  ['ArrowUp', 16.25, R[4], 1, 1], ...row(R[5], 15.25, ['ArrowLeft', 'ArrowDown', 'ArrowRight']),
  ...row(R[1], 18.5, ['NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract']),
  ...row(R[2], 18.5, ['Numpad7', 'Numpad8', 'Numpad9']), ['NumpadAdd', 21.5, R[2], 1, 2],
  ...row(R[3], 18.5, ['Numpad4', 'Numpad5', 'Numpad6']),
  ...row(R[4], 18.5, ['Numpad1', 'Numpad2', 'Numpad3']), ['NumpadEnter', 21.5, R[4], 1, 2],
  ['Numpad0', 18.5, R[5], 2, 1], ['NumpadDecimal', 20.5, R[5], 1, 1],
];
export const BOARD_W = 22.5, BOARD_H = 6.3;
const MOD_OF = { ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt' };
const LAYERS = [[], ['Ctrl'], ['Alt'], ['Shift'], ['Ctrl', 'Alt'], ['Ctrl', 'Shift'], ['Alt', 'Shift'], ['Ctrl', 'Alt', 'Shift']];
const layerOf = (mods) => ({ ctrl: mods.includes('Ctrl'), alt: mods.includes('Alt'), shift: mods.includes('Shift') });

// ---------- the editor ----------
// Edits a copy; nothing changes until Save. deps: { h, modal, current, save(map), close(), toast(text, bad),
// exportKeys(map) -> path, importKeys() -> { path, keys } }.
export function openKeyEditor({ h, modal, current, save, close, toast, exportKeys, importKeys }) {
  const ed = {
    work: structuredClone(current), toggled: { ctrl: false, alt: false, shift: false }, held: { ctrl: false, alt: false, shift: false },
    key: null, search: '', capture: null, pending: null, msg: null, saving: false,
  };
  const layer = () => ({ ctrl: ed.toggled.ctrl || ed.held.ctrl, alt: ed.toggled.alt || ed.held.alt, shift: ed.toggled.shift || ed.held.shift });
  const dirty = () => !sameKeymap(ed.work, current);
  const on = (combo) => ACTIONS.filter((a) => (ed.work[a.id] || []).includes(combo));

  const board = h('div', { class: 'kb', role: 'group', 'aria-label': 'Keyboard' });
  const keyEls = new Map();
  for (const [code, x, y, w, ht] of BOARD) {
    const el = h('div', {
      class: 'kb-key', 'data-code': code,
      onclick: () => { if (MOD_OF[code]) { ed.toggled[MOD_OF[code]] = !ed.toggled[MOD_OF[code]]; } else if (!UNASSIGNABLE.has(code)) { ed.key = code; } paint(); },
      ondragover: (e) => { if (!UNASSIGNABLE.has(code)) { e.preventDefault(); el.classList.add('drop'); } },
      ondragleave: () => el.classList.remove('drop'),
      ondrop: (e) => { e.preventDefault(); el.classList.remove('drop'); const id = e.dataTransfer.getData('text/x-shotready-action'); if (ACTION[id]) { ed.key = code; assign(id, makeCombo(layer(), code)); } },
    });
    for (const [k, v] of [['--x', x], ['--y', y], ['--w', w], ['--h', ht]]) el.style.setProperty(k, String(v));
    el.style.setProperty('--bw', String(BOARD_W));
    el.style.setProperty('--bh', String(BOARD_H));
    keyEls.set(code, el);
    board.append(el);
  }
  const mods = h('div', { class: 'seg kb-mods', role: 'group', 'aria-label': 'Modifiers shown' });
  const msg = h('div', { class: 'kb-msg', 'aria-live': 'polite' });
  const searchBox = h('input', { type: 'search', placeholder: 'Search commands or keys, e.g. ISO or Ctrl+W', 'aria-label': 'Search shortcuts', oninput: (e) => { ed.search = e.target.value; paintList(); } });
  const list = h('div', { class: 'kb-list' });
  const detail = h('div', { class: 'kb-detail' });
  const saveBtn = h('button', { class: 'primary', onclick: doSave }, 'Save');
  const dialog = h('div', { class: 'dialog kb-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keyboard shortcuts' },
    h('div', { class: 'kb-head' }, h('h2', {}, 'Keyboard shortcuts'),
      h('span', { class: 'kb-legend' }, h('i', { class: 'sw app' }), SCOPES.app, h('i', { class: 'sw menu' }), SCOPES.menu, h('i', { class: 'sw both' }), 'Both'),
      h('span', { class: 'grow' }), h('span', { class: 'dim' }, 'Show keys with'), mods),
    board, msg,
    h('div', { class: 'kb-bottom' }, h('div', { class: 'kb-left' }, searchBox, list), detail),
    h('div', { class: 'actions' },
      h('p', { class: 'hint grow' }, 'Drag a command onto a key, or press + and then the key. Hold Ctrl, Alt or Shift (or click them on the drawing) to see what they do with each key. Keys work while the ShotReady window is in front and no text box is being typed in.'),
      exportKeys ? h('button', { title: 'Save these shortcuts to a file, to load on another computer', onclick: doExport }, 'Export…') : null,
      importKeys ? h('button', { title: 'Load shortcuts from a file exported on another computer', onclick: doImport }, 'Import…') : null,
      h('button', { onclick: () => { ed.work = defaultKeymap(); ed.pending = null; ed.capture = null; say('All shortcuts back to the defaults. Save to keep them.'); paint(); } }, 'Reset all to defaults'),
      h('button', { onclick: tryClose }, 'Cancel'), saveBtn));

  function say(text, bad = false) { ed.msg = text ? { text, bad } : null; paintMsg(); }

  // Give a command a shortcut; a clash in its scope asks first.
  function assign(id, combo) {
    const a = ACTION[id];
    ed.capture = null;
    if (RESERVED[combo]) { say(`${comboName(combo)} is kept for ${RESERVED[combo]}.`, true); paint(); return; }
    if ((ed.work[id] || []).includes(combo)) { say(`${comboName(combo)} is already ${a.name}.`); paint(); return; }
    if ((ed.work[id] || []).length >= MAX_KEYS) { say(`${a.name} has ${MAX_KEYS} shortcuts already: take one off first.`, true); paint(); return; }
    const others = clashes(ed.work, id, combo);
    if (others.length) { ed.pending = { id, combo, others }; ed.msg = null; paint(); return; }
    ed.work[id] = [...(ed.work[id] || []), combo];
    const also = ACTIONS.filter((x) => x.scope !== a.scope && (ed.work[x.id] || []).includes(combo));
    say(`${comboName(combo)}: ${a.name}${also.length ? `. ${a.scope === 'menu' ? 'With no menu open' : 'While a menu is open'} it still does ${also.map((x) => x.name).join(', ')}` : ''}.`);
    paint();
  }
  function unassign(id, combo) { ed.work[id] = (ed.work[id] || []).filter((c) => c !== combo); ed.pending = null; say(`${comboName(combo)} taken off ${ACTION[id].name}.`); paint(); }
  function resetOne(id) { ed.work[id] = [...ACTION[id].keys]; for (const c of ed.work[id]) for (const o of clashes(ed.work, id, c)) ed.work[o] = ed.work[o].filter((x) => x !== c); say(`${ACTION[id].name} back on ${keysOf(ed.work, id).join(', ') || 'no key'}.`); paint(); }

  async function doSave() {
    if (ed.saving) return;
    ed.saving = true;
    try { await save(structuredClone(ed.work)); finish(); toast('Keyboard shortcuts saved'); } catch (e) { say(String(e.message || e), true); } finally { ed.saving = false; }
  }
  const fileOf = (p) => String(p).split(/[\\/]/).pop();
  const why = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  async function doExport() {
    try { const path = await exportKeys(structuredClone(ed.work)); if (path) say(`Exported to ${fileOf(path)}${dirty() ? ' (with the changes not saved yet)' : ''}. Import it on the other computer.`); } catch (e) { say(why(e), true); }
  }
  async function doImport() {
    try {
      const r = await importKeys();
      if (!r) return;
      const changed = ACTIONS.filter((a) => JSON.stringify([...(r.keys[a.id] || [])].sort()) !== JSON.stringify([...(ed.work[a.id] || [])].sort())).length;
      ed.work = r.keys;
      ed.pending = null;
      ed.capture = null;
      paint();
      say(`Imported ${fileOf(r.path)}${r.version ? ` (ShotReady ${r.version})` : ''}: ${changed ? `${changed} command${changed === 1 ? '' : 's'} changed` : 'the same as here'}. Save to keep them.`);
    } catch (e) { say(why(e), true); }
  }
  function tryClose() {
    if (dirty() && !ed.confirmClose) { ed.confirmClose = true; say('Changes not saved: press Cancel again to throw them away, or Save.', true); return; }
    finish();
  }
  function unlisten() { removeEventListener('keydown', onKey, true); removeEventListener('keyup', onKeyUp, true); removeEventListener('blur', onBlur); }
  function finish() { unlisten(); close(); }

  // The keyboard: while + is waiting, the next key press is the shortcut. Otherwise a key press
  // shows that key, and held modifiers show what they do.
  function onKey(e) {
    if (!dialog.isConnected) { unlisten(); return; }
    if (MOD_OF[e.code]) { ed.held = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }; paintBoard(); if (ed.capture) e.preventDefault(); return; }
    ed.held = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey };
    if (ed.capture) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      const combo = comboOf(e);
      if (!combo) { say(`${keyName(e.code)} cannot be a shortcut. Press another key.`, true); return; }
      ed.key = e.code;
      assign(ed.capture, combo);
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (ed.pending) { ed.pending = null; paint(); } else tryClose(); return; }
    if (e.target.closest?.('input, select, textarea, button')) return;
    if (!UNASSIGNABLE.has(e.code) && keyEls.has(e.code)) { e.preventDefault(); ed.key = e.code; paint(); }
  }
  function onKeyUp(e) { ed.held = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }; paintBoard(); }
  function onBlur() { ed.held = { ctrl: false, alt: false, shift: false }; paintBoard(); }

  function paintBoard() {
    const l = layer();
    mods.replaceChildren(...MODS.map((m) => h('button', { class: l[m.toLowerCase()] ? 'on' : '', 'aria-pressed': String(!!l[m.toLowerCase()]), onclick: () => { ed.toggled[m.toLowerCase()] = !ed.toggled[m.toLowerCase()]; paint(); } }, m)));
    for (const [code, el] of keyEls) {
      const acts = UNASSIGNABLE.has(code) ? [] : on(makeCombo(l, code));
      const app = acts.some((a) => a.scope === 'app'), menu = acts.some((a) => a.scope === 'menu');
      const mod = MOD_OF[code];
      el.className = ['kb-key', app && menu ? 'both' : app ? 'app' : menu ? 'menu' : '', mod && l[mod] ? 'held' : '', UNASSIGNABLE.has(code) && !mod ? 'off' : '', mod ? 'mod' : '', ed.key === code ? 'sel' : '', RESERVED[makeCombo(l, code)] ? 'reserved' : ''].filter(Boolean).join(' ');
      el.title = acts.length ? `${comboName(makeCombo(l, code))}: ${acts.map((a) => `${a.name}${a.scope === 'menu' ? ' (menu open)' : ''}`).join('; ')}` : RESERVED[makeCombo(l, code)] ? `${comboName(makeCombo(l, code))}: ${RESERVED[makeCombo(l, code)]}` : keyName(code);
      el.replaceChildren(h('span', { class: 'kb-acts' }, acts.map((a) => a.name).join(' / ')), h('span', { class: 'kb-cap' }, keyName(code)));
    }
  }

  function paintMsg() {
    if (ed.pending) {
      const { id, combo, others } = ed.pending;
      msg.className = 'kb-msg warn';
      msg.replaceChildren(h('span', {}, `${comboName(combo)} is already ${others.map((o) => ACTION[o].name).join(', ')}${ACTION[id].scope === 'menu' ? ' while a menu is open' : ''}. `),
        h('button', { class: 'small primary', onclick: () => { for (const o of others) ed.work[o] = ed.work[o].filter((c) => c !== combo); ed.pending = null; ed.work[id] = [...(ed.work[id] || []), combo]; say(`${comboName(combo)} is now ${ACTION[id].name}; ${others.map((o) => ACTION[o].name).join(', ')} lost it.`); paint(); } }, `Use it for ${ACTION[id].name}`),
        h('button', { class: 'small', onclick: () => { ed.pending = null; say(`${comboName(combo)} left as it was.`); paint(); } }, 'Keep it as it is'));
      return;
    }
    msg.className = `kb-msg${ed.msg?.bad ? ' err' : ''}`;
    msg.replaceChildren(ed.capture ? `Press the shortcut for ${ACTION[ed.capture].name} (with Ctrl, Alt or Shift if you want them)…` : ed.msg?.text || '');
  }

  function paintList() {
    const q = ed.search.trim().toLowerCase();
    const rows = [];
    let group = null;
    for (const a of ACTIONS) {
      const names = keysOf(ed.work, a.id);
      if (q && !`${a.group} ${a.name} ${names.join(' ')} ${SCOPES[a.scope]}`.toLowerCase().includes(q)) continue;
      if (a.group !== group) { group = a.group; rows.push(h('div', { class: 'kb-group' }, group)); }
      const changed = JSON.stringify([...(ed.work[a.id] || [])].sort()) !== JSON.stringify([...a.keys].sort());
      rows.push(h('div', {
        class: `kb-row${ed.capture === a.id ? ' capturing' : ''}`, draggable: 'true', 'data-action': a.id,
        ondragstart: (e) => { e.dataTransfer.setData('text/x-shotready-action', a.id); e.dataTransfer.effectAllowed = 'link'; },
      },
      h('i', { class: `sw ${a.scope}`, title: SCOPES[a.scope] }),
      h('span', { class: 'kb-name' }, a.name),
      h('span', { class: 'kb-chips' }, (ed.work[a.id] || []).map((c) => h('span', { class: 'kb-chip' },
        h('button', { class: 'link', title: 'Show this key', onclick: () => { const s = splitCombo(c); ed.key = s.code; ed.toggled = { ctrl: s.ctrl, alt: s.alt, shift: s.shift }; paint(); } }, comboName(c)),
        h('button', { class: 'x', 'aria-label': `Take ${comboName(c)} off ${a.name}`, onclick: () => unassign(a.id, c) }, '×'))),
      ed.capture === a.id ? h('span', { class: 'kb-press' }, 'Press a key…') : null),
      h('button', { class: 'small', 'aria-label': `Add a shortcut to ${a.name}`, title: 'Add a shortcut: press the key next', onclick: () => { ed.capture = ed.capture === a.id ? null : a.id; ed.pending = null; ed.msg = null; paint(); } }, ed.capture === a.id ? 'Cancel' : '+'),
      changed ? h('button', { class: 'small', title: `Back to the default (${a.keys.map(comboName).join(', ') || 'no key'})`, 'aria-label': `Reset ${a.name}`, onclick: () => resetOne(a.id) }, '↺') : null));
    }
    list.replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, 'Nothing matches.')]));
  }

  function paintDetail() {
    if (!ed.key) { detail.replaceChildren(h('h3', {}, 'Key'), h('p', { class: 'empty' }, 'Click a key on the drawing, or press it, to see everything it does.')); return; }
    detail.replaceChildren(h('h3', {}, `Key: ${keyName(ed.key)}`),
      h('table', { class: 'kb-mods-table' }, h('tbody', {}, LAYERS.map((m) => {
        const combo = makeCombo(layerOf(m), ed.key);
        const acts = on(combo);
        return h('tr', { class: acts.length ? '' : 'none' }, h('td', {}, m.join('+') || 'None'),
          h('td', {}, RESERVED[combo] ? h('span', { class: 'dim' }, RESERVED[combo]) : acts.length ? acts.map((a) => h('span', { class: 'kb-chip' }, h('i', { class: `sw ${a.scope}` }), a.name,
            h('button', { class: 'x', 'aria-label': `Take ${comboName(combo)} off ${a.name}`, onclick: () => unassign(a.id, combo) }, '×'))) : '—'));
      }))));
  }

  function paint() { ed.confirmClose = false; paintBoard(); paintMsg(); paintList(); paintDetail(); saveBtn.disabled = !dirty(); }

  addEventListener('keydown', onKey, true);
  addEventListener('keyup', onKeyUp, true);
  addEventListener('blur', onBlur);
  modal.replaceChildren(dialog);
  modal.hidden = false;
  paint();
  searchBox.focus();
  return { finish };
}
