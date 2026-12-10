// The readings that can go under each camera's picture: the usual ones, more named ones the camera
// reports (off the card until added), and any other value the camera reports, by its own name
// ("raw:c.1.knee"). Shared by the window (to draw them) and the app (to send the values they need).

// The usual readings, drawn by the window (app.js), in their default order.
export const BASIC = ['sdi', 'gamma', 'shutter', 'focus', 'wb', 'caf', 'iso', 'people', 'wfm', 'power', 'sd', 'rgb', 'iris', 'sensor'];

const onOff = (v) => (/^on$/i.test(v) ? 'ON' : /^off$/i.test(v) ? 'OFF' : v);
const words = (v) => onOff(String(v).replace(/_/g, ' '));
const CODECS = { xfavc: 'XF-AVC', xfavcs: 'XF-AVC S', xfhevc: 'XF-HEVC', xfhevcs: 'XF-HEVC S', raw: 'Cinema RAW Light', rawlt: 'Cinema RAW Light LT', rawst: 'Cinema RAW Light ST', rawhq: 'Cinema RAW Light HQ' };

// More readings, each from the camera's own values. fmt gets the values in the order of keys.
export const EXTRA = [
  { id: 'lens', label: 'Lens', keys: ['c.1.lens.name'] },
  { id: 'nd', label: 'ND', keys: ['c.1.nd.filter'], fmt: (v) => (v === '0' ? 'OFF' : v) },
  { id: 'codec', label: 'Codec', keys: ['f.rec.format.media1'], fmt: (v) => CODECS[v] || v },
  { id: 'rec', label: 'Recording', keys: ['f.rec.status'], fmt: words },
  { id: 'timecode', label: 'Timecode', keys: ['f.timecode.frame'], fmt: (v) => ({ df: 'Drop frame', ndf: 'Non-drop frame' }[v] || v) },
  { id: 'eis', label: 'Digital IS', keys: ['c.1.eis'], fmt: onOff },
  { id: 'zoom', label: 'Tele-converter', keys: ['c.1.zoom.mode', 'c.1.zoom.mag'], fmt: (m, mag) => (/^off$/i.test(m) ? 'OFF' : mag ? `${words(m)} ${Number(mag) / 100}x` : words(m)) },
  { id: 'focusMode', label: 'Focus mode', keys: ['c.1.focus', 'c.1.focus.auto'], fmt: (f, a) => (f === 'auto' && a ? `Auto · ${words(a)}` : words(f)) },
  { id: 'afFrame', label: 'AF frame', keys: ['c.1.focus.frame.1'], fmt: words },
  { id: 'isoMode', label: 'ISO mode', keys: ['c.1.me.iso.mode'], fmt: words },
  { id: 'irisMode', label: 'Iris mode', keys: ['c.1.me.diaphragm.mode'], fmt: words },
  { id: 'knee', label: 'Knee', keys: ['c.1.knee', 'c.1.knee.slope'], fmt: (k, s) => (/^on$/i.test(k) && s !== undefined ? `ON · slope ${s}` : onOff(k)) },
  { id: 'black', label: 'Black level', keys: ['c.1.blacklevel'] },
  { id: 'look', label: 'Look file', keys: ['c.1.lookfile'], fmt: onOff },
  { id: 'bars', label: 'Color bars', keys: ['c.1.colorbar'], fmt: onOff },
  { id: 'viewAssist', label: 'View Assist', keys: ['monitoring.output1.viewassist'], fmt: onOff },
  { id: 'osd', label: 'Camera display', keys: ['m.onscreen'], fmt: onOff },
  { id: 'tallyLamp', label: 'Tally lamp', keys: ['f.tally', 'f.tally.mode'], fmt: (t, m) => (/^on$/i.test(t) && m ? `ON · ${words(m)}` : onOff(t)) },
  { id: 'battery', label: 'Battery', keys: ['s.power.percent'], fmt: (v) => `${v}%` },
  { id: 'volt', label: 'Power voltage', keys: ['s.power.volt'], fmt: (v) => `${Number(v) / 10} V` },
  { id: 'model', label: 'Model', keys: ['s.hardware'] },
  { id: 'firmware', label: 'Firmware', keys: ['s.firmware'] },
  { id: 'mac', label: 'MAC address', keys: ['s.hardware.address'] },
];
export const EXTRA_BY_ID = Object.fromEntries(EXTRA.map((e) => [e.id, e]));

// A value of the camera's own, by its name: "raw:c.1.knee".
const RAW = /^raw:([A-Za-z0-9._-]{1,80})$/;
export const rawKey = (id) => RAW.exec(id)?.[1] || null;
// Settings, not readings: a camera's lists of choices and limits.
export const isSettingDetail = (key) => /\.(list|min|max|step)$/.test(key);
const known = (id) => BASIC.includes(id) || !!EXTRA_BY_ID[id] || (!!rawKey(id) && !isSettingDetail(rawKey(id)));

// A saved layout made whole: unknown readings dropped, at most 60; the usual readings it does not
// mention added (shown), and the named extras it does not mention added hidden.
export function readingsLayout(saved) {
  const order = (Array.isArray(saved?.order) ? saved.order : []).filter((id, i, a) => typeof id === 'string' && known(id) && a.indexOf(id) === i).slice(0, 60);
  const hidden = (Array.isArray(saved?.hidden) ? saved.hidden : []).filter((id) => order.includes(id));
  for (const id of BASIC) if (!order.includes(id)) order.push(id);
  for (const e of EXTRA) if (!order.includes(e.id)) { order.push(e.id); hidden.push(e.id); }
  // A value of the camera's own that is taken off the card is dropped, not kept hidden.
  return { order: order.filter((id) => !(rawKey(id) && hidden.includes(id))), hidden: hidden.filter((id) => !rawKey(id)) };
}

// The camera values the shown extra readings need, for the app to send with each camera.
export function readingKeys(layout) {
  const keys = new Set();
  for (const id of layout.order) {
    if (layout.hidden.includes(id)) continue;
    if (EXTRA_BY_ID[id]) for (const k of EXTRA_BY_ID[id].keys) keys.add(k);
    else if (rawKey(id)) keys.add(rawKey(id));
  }
  return [...keys];
}

// What an extra reading shows, from a camera's values; null when the camera reports none of them.
export function extraText(id, values) {
  const raw = rawKey(id);
  if (raw) return values?.[raw] === undefined || values[raw] === '' ? null : String(values[raw]);
  const e = EXTRA_BY_ID[id];
  const vals = e.keys.map((k) => (values?.[k] === '' ? undefined : values?.[k]));
  if (vals[0] === undefined) return null;
  return String(e.fmt ? e.fmt(...vals) : vals[0]);
}
export const extraLabel = (id) => rawKey(id) || EXTRA_BY_ID[id]?.label || id;
