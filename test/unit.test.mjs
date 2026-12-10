// The unit tests. Run with: npm test
// They use simulated camera servers, so no camera is needed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShotReadyService } from '../src/core/service.mjs';
import dgram from 'node:dgram';
import { checkCamera, summarize, PROFILES, DEFAULT_STANDARDS, mandatoryChecks, oneShotAf, continuousAf, copyPlan, digitalIsPlan, cameraControls, atemVideoFormat, resolutionControl, resolutionFor, sensorControl, sensorText, essentials, powerOf } from '../src/core/engine.mjs';
import { findAtems, parseDns, atemsInAnswer, sweepTargets, mdnsQuery } from '../src/core/atem-discovery.mjs';
import { decodeJpeg } from '../src/core/jpeg.mjs';
import { parseCube, rangesFromName } from '../src/core/cube.mjs';
import { normalizeFocus } from '../src/core/focus.mjs';
import { readMp4, Mp4Writer, avcEntry, codecString } from '../src/core/mp4.mjs';
import { amfEncode, amfDecode, chunkMessage, ChunkReader, parseRtmpUrl, RtmpPublisher, MSG } from '../src/core/rtmp.mjs';
import { RtmpTestServer } from '../src/sim/rtmp-server.mjs';
import { lumaStats } from '../src/core/waveform.mjs';
import { AtemLink, FakeAtemLink } from '../src/core/atem.mjs';
import { AtemThread } from '../src/core/atem-thread.mjs';
import { startSimulator, SIM_SENSOR, goodCamera } from '../src/sim/cameras.mjs';

const mac = (n) => `00:00:85:00:00:0${n}`;
const find = (rows, check) => rows.find((x) => x.check === check);
const rowsFor = (r, label) => r.labels.find((l) => l.label === label).results;
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 5)); }
  return false;
};

let sim;
before(async () => {
  sim = await startSimulator([1, 2, 3].map((n) => ({ id: `C80-${n}`, info: goodCamera({ 's.hardware.address': mac(n) }) })));
});
after(() => sim.close());
beforeEach(() => {
  for (const [id, b] of Object.entries(sim.bodies)) {
    b.dropStreams();
    b.info = goodCamera({ 's.hardware.address': mac(Number(id.at(-1))) });
    b.frame = null; b.focus = null; b.refuse = null; b.controls = [];
  }
});

function service() {
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1 });
  svc.cfg.pollSeconds = 3600;
  return svc;
}

// 1. The recorder must never get a colour picture.
test('gamma: flat Canon Log is green, every colour gamma is red', () => {
  const gammaOf = (gamma) => find(checkCamera(summarize(goodCamera({ 'c.1.gamma': gamma })), {}, PROFILES['4K25'], DEFAULT_STANDARDS), 'Gamma');
  for (const g of ['clog2_cgamut', 'clog3_cgamut', 'clog3_bt2020', 'clog3_bt709']) assert.equal(gammaOf(g).status, 'green', g);
  for (const g of ['pq_bt2020', 'hlg_bt2020', 'widedr_bt709', 'standard_bt709', 'canon709_bt709']) {
    assert.equal(gammaOf(g).status, 'red', g);
    assert.match(gammaOf(g).detail, /colour picture to the recorder/);
  }
});

// 2. The whole check, from cameras to verdict.
test('verdict: good cameras are READY, and the wrong profile makes them NOT READY', async () => {
  const svc = service();
  await svc.assignInOrder();
  await svc.setSwitcher('2me');
  const ready = await svc.check({ force: true });
  assert.equal(ready.reds, 0);
  assert.equal(rowsFor(ready, 'Cam-01').filter((x) => x.status === 'yellow').length, 0);
  const hd = await svc.setProfile('HD25');
  assert.equal(hd.verdict, 'not-ready');
  assert.match(find(rowsFor(hd, 'Cam-01'), 'SDI output').detail, /1080p25/);
});

// 3. The mandatory settings are judged from what the camera reports.
test('Digital IS for all cameras: the camera\'s own On mode, its own key, nothing when it has none', () => {
  assert.deepEqual(digitalIsPlan({}, { 'c.1.eis': 'off', 'c.1.eis.list': 'off,on1,on2' }, true), [{ key: 'c.1.eis', name: 'Digital IS', value: 'on1' }]);
  assert.deepEqual(digitalIsPlan({}, { 'c.1.eis': 'off', 'c.1.eis.list': 'off,on' }, true)[0].value, 'on');
  assert.deepEqual(digitalIsPlan({}, { 'c.1.eis': 'on2' }, false), [{ key: 'c.1.eis', name: 'Digital IS', value: 'off' }]);
  assert.deepEqual(digitalIsPlan({}, { 'c.1.is': 'off' }, true), [{ key: 'c.1.is', name: 'Digital IS', value: 'on1' }]);
  assert.deepEqual(digitalIsPlan({}, { 'c.1.gamma': 'clog2_cgamut' }, true), []);
});

test('mandatory settings: the camera values decide pass or fail', () => {
  const std = { mandatory: { digitalIS: ['c.1.eis'], baseIso: ['c.1.me.baseiso'], teleConverter: ['c.1.zoom.mode'] } };
  const rows = (over) => { const info = goodCamera(over); return mandatoryChecks(info, summarize(info), std); };
  assert.equal(find(rows({ 'c.1.eis': 'on1' }), 'Digital IS').detail, 'ON (must be OFF)');
  assert.equal(find(rows({ 'c.1.zoom.mode': 'mag', 'c.1.zoom.mag': '250' }), 'Tele-converter').detail, 'ON at 2.5x (must be OFF)');
  assert.equal(find(rows({ 'c.1.me.iso': '6400' }), 'Base ISO range').status, 'red');
  assert.equal(find(rows({ 'c.1.me.iso': '800' }), 'Base ISO range').status, 'green');
  for (const gone of ['Sensor mode', 'Lens stabilization', 'Lens filter']) assert.equal(find(rows({}), gone), undefined, `${gone} is no longer checked`);
});

// 4. A setting changed on the camera reaches the screen straight away, with no new read.
test('live updates: a pushed change reaches the result without another request', async () => {
  const svc = service();
  await svc.assignInOrder();
  svc.startLive();
  try {
    assert.ok(await until(() => svc.liveStatus().connected === 3), 'all camera streams connect');
    const before = sim.bodies['C80-1'].requests;
    for (const iso of ['1000', '1250', '1600']) {
      const seen = new Promise((res) => { const on = (r) => { if (r.labels[0].summary.iso === iso) { svc.off('result', on); res(); } }; svc.on('result', on); });
      sim.bodies['C80-1'].update({ 'c.1.me.iso': iso });
      await Promise.race([seen, new Promise((_, no) => setTimeout(() => no(new Error(`ISO ${iso} never arrived`)), 1000))]);
    }
    assert.equal(sim.bodies['C80-1'].requests, before, 'no extra requests were needed');
  } finally { svc.stop(); }
});

// 5. The live view: frames and focus run only for a camera someone is watching.
test('live view: watching a camera starts frames and focus, and leaving stops them', async () => {
  const guide = (level) => ({ status: true, level, angle: level === 2 ? 0 : 30, dir: 'front', pos: { x: 5000, y: 5000, w: 1000, h: 1750 } });
  const cam = sim.bodies['C80-1'];
  cam.frame = () => Buffer.from([0xff, 0xd8, 0, 0xff, 0xd9]);
  cam.setFocus(guide(2));
  const svc = service();
  const focus = [];
  svc.on('focus', (e) => focus.push(e));
  try {
    svc.startLive();
    const { 'C80-1': base } = await svc.feedBase();
    assert.equal(svc.cams['C80-1'].mode.parallel, 0, 'nobody watching: no picture requests');
    assert.equal(cam.metaSubs.size, 0, 'nobody watching: no focus connection');

    let bytes = 0;
    const u = new URL(`${base}/C80-1.mjpeg`);
    const viewer = http.get({ host: u.hostname, port: u.port, path: u.pathname }, (res) => res.on('data', (c) => { bytes += c.length; }));
    assert.ok(await until(() => svc.cams['C80-1'].mode.parallel === 4), 'watched: the most overlapping requests');
    assert.ok(await until(() => bytes > 200), 'pictures reach the viewer');
    assert.ok(await until(() => focus.at(-1)?.focus?.focused === true), 'in focus is reported');
    cam.setFocus(guide(0));
    assert.ok(await until(() => focus.at(-1)?.focus?.focused === false), 'a change in focus is pushed');

    viewer.destroy();
    assert.ok(await until(() => svc.cams['C80-1'].mode.parallel === 0 && cam.metaSubs.size === 0), 'leaving stops pictures and focus');
  } finally { svc.stop(); }
});

test('picture off per camera: no frames at all, even with someone watching, kept between runs, and back on', async () => {
  const cam = sim.bodies['C80-1'];
  cam.frame = () => Buffer.from([0xff, 0xd8, 0, 0xff, 0xd9]);
  const dir = mkdtempSync(join(tmpdir(), 'shotready-'));
  const make = () => new ShotReadyService(dir, { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, waveform: true });
  let svc = make();
  try {
    await svc.assignInOrder();
    svc.startLive();
    await svc.check({ force: true });
    const { 'C80-1': base } = await svc.feedBase();
    assert.ok(await until(() => svc.cams['C80-1'].mode.parallel === 1), 'nobody watching: slow frames for the waveform');
    const u = new URL(`${base}/C80-1.mjpeg`);
    const viewer = http.get({ host: u.hostname, port: u.port, path: u.pathname }, (res) => res.resume());
    assert.ok(await until(() => svc.cams['C80-1'].mode.parallel === 4 && cam.metaSubs.size === 1), 'watched: live');
    // Off: nothing at all, though the viewer is still connected (the phone view, for one).
    assert.equal(svc.setPicture('C80-1', false), true);
    assert.ok(await until(() => svc.cams['C80-1'].mode.parallel === 0 && cam.metaSubs.size === 0), 'off: no frames, no focus data');
    assert.equal(svc.waves['C80-1'], undefined, 'no waveform reading left over');
    await svc.check({ force: true });
    assert.equal(svc.lastResult.labels.find((l) => l.body === 'C80-1').pictureOff, true);
    assert.equal(svc.lastResult.labels.find((l) => l.body === 'C80-2').pictureOff, false, 'one camera only');
    viewer.destroy();
    svc.stop();
    svc = make(); // kept between runs
    svc.startLive();
    await svc.check({ force: true });
    assert.equal(svc.lastResult.labels.find((l) => l.body === 'C80-1').pictureOff, true);
    assert.equal(svc.cams['C80-1'].mode.parallel, 0);
    svc.setPicture('C80-1', true);
    assert.ok(await until(() => svc.cams['C80-1'].mode.parallel === 1), 'back on: the waveform frames again');
    await assert.rejects(async () => svc.setPicture('C99-9', false), /Unknown body/);
  } finally { svc.stop(); }
});

// 6. 1-Shot AF is control.cgi?c.1.focus.action=one_shot, sent whenever the lens is on AF. Continuous AF
// is c.1.focus=auto AND c.1.focus.auto=continuous, so focus=auto alone must not block anything.
test('1-Shot AF: sent whenever the lens is on AF, judged on what the camera says at the press', async () => {
  assert.equal(continuousAf(goodCamera({ 'c.1.focus': 'auto', 'c.1.focus.auto': 'continuous' })), true);
  assert.equal(continuousAf(goodCamera({ 'c.1.focus': 'auto', 'c.1.focus.auto': 'one_shot' })), false);
  assert.equal(summarize(goodCamera({ 'c.1.focus': 'auto', 'c.1.focus.auto': 'one_shot' })).continuousAf, 'off');
  for (const over of [{ 'c.1.focus.action.list': 'one_shot,stop' }, { 'c.1.focus': 'auto', 'c.1.focus.auto': 'one_shot' }, { 'c.1.focus': 'auto', 'c.1.focus.auto': 'continuous' }]) {
    assert.deepEqual(oneShotAf(goodCamera(over)).params, { 'c.1.focus.action': 'one_shot' }, JSON.stringify(over));
  }
  assert.match(oneShotAf(goodCamera({ 'c.1.lens.focus': 'mf' })).why, /lens switch is on MF/);

  const cam = sim.bodies['C80-1'];
  cam.info = { ...cam.info, 'c.1.lens.focus': 'mf', 'c.1.focus': 'auto', 'c.1.focus.auto': 'one_shot' };
  const svc = service();
  await svc.check({ force: true });
  // The lens switch goes to AF on the camera before ShotReady's next read: the press still works.
  cam.info = { ...cam.info, 'c.1.lens.focus': 'af' };
  await svc.moveFocus('C80-1', 'one_shot');
  assert.deepEqual(cam.controls, [{ 'c.1.focus.action': 'one_shot' }]);
  cam.refuse = ['c.1.focus.action'];
  await assert.rejects(svc.moveFocus('C80-1', 'one_shot'), /the camera refused 1-Shot AF \(403/);
});

// 7. With the AF frame on Auto there is no box to place, so a click on the picture is a 1-Shot AF.
test('click on the picture: AF frame on Auto focuses instead of refusing', async () => {
  const cam = sim.bodies['C80-2'];
  cam.info = { ...cam.info, 'c.1.focus.frame.1': 'auto' };
  const svc = service();
  await svc.check({ force: true });
  const done = await svc.setFocusFrame('C80-2', 0.3, 0.6);
  assert.equal(done.autoFrame, true);
  assert.deepEqual(cam.controls, [{ 'c.1.focus.action': 'one_shot' }], 'no frame position sent, one 1-Shot AF');
  cam.info = { ...cam.info, 'c.1.focus.frame.1': 'spot' };
  await svc.check({ force: true });
  await svc.setFocusFrame('C80-2', 0.5, 0.5);
  assert.deepEqual(cam.controls.slice(1), [{ 'c.1.focus.frame.1.x': '5000', 'c.1.focus.frame.1.y': '5000' }, { 'c.1.focus.action': 'one_shot' }]);
  // With Continuous AF on, the camera follows the box itself: no 1-Shot AF on a click.
  cam.info = { ...cam.info, 'c.1.focus': 'auto', 'c.1.focus.auto': 'continuous' };
  await svc.check({ force: true });
  await svc.setFocusFrame('C80-2', 0.25, 0.25);
  assert.deepEqual(cam.controls.slice(3), [{ 'c.1.focus.frame.1.x': '2500', 'c.1.focus.frame.1.y': '2500' }]);
});

// 8. The ATEM is found on any network: by Bonjour, or by knocking on its control port.
test('ATEM search: Bonjour answers and control-port answers are both found', async () => {
  // A Bonjour answer with name compression, as an ATEM sends it, next to a HyperDeck that is not one.
  const name = (n) => Buffer.concat([...n.split('.').map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)])), Buffer.from([0])]);
  const rec = (n, type, data) => { const h = Buffer.alloc(10); h.writeUInt16BE(type, 0); h.writeUInt16BE(1, 2); h.writeUInt32BE(10, 4); h.writeUInt16BE(data.length, 8); return Buffer.concat([n, h, data]); };
  const svcName = name('_blackmagic._tcp.local');
  const head = Buffer.alloc(12); head.writeUInt16BE(0x8400, 2); head.writeUInt16BE(5, 6);
  const ptrAt = 12; // the service name sits right after the header, so later names can point at it
  const ref = (at) => Buffer.from([0xc0 | (at >> 8), at & 255]);
  const under = (label) => Buffer.concat([Buffer.from([Buffer.byteLength(label)]), Buffer.from(label), ref(ptrAt)]);
  const inst = under('ATEM 2 ME Production');
  const deck = under('HyperDeck Studio');
  const txt = (pairs) => Buffer.concat(pairs.map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])));
  const srv = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x26, 0xb6]), name('atem-2me.local')]);
  const packet = Buffer.concat([head,
    rec(svcName, 12, inst), rec(ref(ptrAt), 12, deck),
    rec(inst, 16, txt(['class=AtemSwitcher', 'name=ATEM 2 M/E Constellation 4K'])), rec(inst, 33, srv),
    rec(name('atem-2me.local'), 1, Buffer.from([10, 0, 0, 40]))]);
  assert.deepEqual(atemsInAnswer(parseDns(packet), '10.0.0.99'), [{ ip: '10.0.0.40', name: 'ATEM 2 M/E Constellation 4K', via: 'Bonjour' }]);
  assert.equal(mdnsQuery().readUInt16BE(4), 1);

  // Every local network, the cameras' networks and Blackmagic's factory address, likeliest first.
  const t = sweepTargets([{ name: 'Wi-Fi', address: '10.0.0.5', prefix: 24 }, { name: 'Ethernet', address: '172.16.4.9', prefix: 16 }], { subnetsOf: ['192.168.8.10'], hosts: ['10.0.0.40'] });
  assert.deepEqual(t.slice(0, 2), ['10.0.0.40', '192.168.10.240']);
  assert.ok(t.includes('192.168.8.200') && t.includes('10.0.0.254') && t.includes('172.16.4.1') && !t.includes('172.16.5.1') && !t.includes('10.0.0.5'));

  // A switcher answering on its control port.
  const fake = dgram.createSocket('udp4');
  fake.on('message', (msg, r) => { if (msg.length === 20) fake.send(Buffer.from([0x10, 0x14, 0x7a, 0x01, 0, 0, 0, 0, 0, 0x3a, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]), r.port, r.address); });
  await new Promise((r) => fake.bind(9910, '127.0.0.1', r));
  try {
    const r = await findAtems({ hints: { hosts: ['127.0.0.1'] }, networks: [], waitMs: 300 });
    assert.deepEqual(r.found.map((f) => [f.ip, f.via]), [['127.0.0.1', 'control port']]);
  } finally { fake.close(); }
});

// 9. No switcher anywhere: the search says so, keeps going, and does not lock Assistant mode.
test('ATEM link: searches when no address is set, and reports none found', async () => {
  let searches = 0;
  const link = new AtemLink({ thread: null, find: async () => { searches++; return { networks: [], found: [] }; } });
  await link.start({ search: true });
  assert.ok(await until(() => link.status.notFound), 'not found is reported');
  assert.equal(searches, 1);
  assert.equal(link.status.configured, false, 'never found, so Assistant mode is not locked');
  link.searchNow();
  assert.ok(await until(() => searches === 2), 'Search now runs another search at once');
  await link.disconnect();
  await link.start({ search: false });
  assert.equal(link.status.enabled, false, 'no address and no search: no ATEM');
});

// 10. The switcher is not where Settings says: the search finds it, and finds it again when it moves.
test('ATEM link: a switcher found by search is connected, and followed to a new address', async () => {
  const { EventEmitter } = await import('node:events');
  let at = '10.0.0.40';
  const switchers = [];
  class Atem extends EventEmitter {
    state = { settings: { videoMode: 1 }, info: { productIdentifier: 'ATEM 2 M/E Constellation 4K' }, inputs: { 1: { longName: 'Cam-01' } }, video: { mixEffects: [{ programInput: 1, previewInput: 2 }] } };
    async connect(ip) { this.ip = ip; switchers.push(this); if (ip === at) setTimeout(() => this.emit('connected'), 5); }
    listVisibleInputs() { return []; }
    async disconnect() {}
    async destroy() {}
  }
  const lib = { Atem, Enums: { VideoMode: { 1: 'P4KHDp25' } } };
  const found = [];
  const link = new AtemLink({ thread: null, load: async () => lib, find: async () => ({ networks: [], found: [{ ip: at, name: '', via: 'control port', network: 'Wi-Fi' }] }), connectMs: 60, goneMs: 40, retryMs: [50] });
  await link.start({ ip: '10.0.0.9', search: true, onFound: (ip) => found.push(ip) });
  assert.ok(await until(() => link.status.connected), 'connected after the search');
  assert.equal(link.status.ip, '10.0.0.40');
  assert.equal(link.status.via, 'control port');
  assert.equal(link.data.name, 'ATEM 2 M/E Constellation 4K');
  assert.equal(link.data.modeLabel, '2160p25');
  assert.deepEqual(found, ['10.0.0.40']);
  assert.equal(switchers[0].ip, '10.0.0.9', 'the address in Settings was tried first');

  // Unplugged from the Ethernet, back on the Wi-Fi with a new address.
  at = '10.0.1.7';
  switchers.at(-1).emit('disconnected');
  assert.ok(await until(() => link.status.connected && link.status.ip === '10.0.1.7'), 'found again at its new address');
  assert.deepEqual(found, ['10.0.0.40', '10.0.1.7']);
  await link.disconnect();
});

// 11. The waveform is measured in each camera's own thread, with no decoder on the main thread, and
// reads the same as Electron's decoder. The picture and its readings were made with Electron.
test('waveform: measured inside the camera thread, matching Electron', async () => {
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAkAEADASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAABgcACf/EACQQAAIBBAAGAwEAAAAAAAAAAAAFAgERMUIDBAaCg9EHEtKB/8QAGgEAAgMBAQAAAAAAAAAAAAAAAAIEBQcDCP/EACIRAAEEAAYDAQAAAAAAAAAAAAABAgMEBTEyQZHRBoGCg//aAAwDAQACEQMRAD8AlavFBer1CCvFBer1MiiPdt7cYKtRerxEIKtRerxEt4jO724wVZoMFeKA9VmgwV4oW8Rnd/cXK9Riq1ByvUYqtS3iM8vbnDtJ8mdSzpG7K/g4X5H6T5C6gn9LsL+Hh/kjKLEShotDqlSumUbeEILvIMYfquSr+j+yxJOuXc6xvzt/FD8j5L1e3nSN+bv44eiRosxKIixEdK8KZMThCO7F8SdqsvX7d2VdJ1KynWN+Zv2R9D9I852dI341+yPolqLMShosRHSKNMmpwRnX7b9Url+l7KakY8xP6X4l+2nofpOY4k6xvK/8Jui0KIizEdGtTJCO6aR2pyr7OEqLEShotDGGOJREWYlERYiYwAURFmJQ0WImMAFERaFERZiYwAf/2Q==', 'base64');
  const electron = { peak:  96,  avg:  57,  low:  5,  r:  99,  g:  97,  b:  93 };
  const close = (got) => Object.keys(electron).every((k) => Math.abs(got[k] - electron[k]) <= 1);
  const pic = decodeJpeg(jpeg);
  assert.ok(close(lumaStats(pic.data, pic.width, pic.height, { bgra: false })), 'the decoder reads like Electron');
  assert.throws(() => decodeJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xc2, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0])), /progressive/);

  const cam = sim.bodies['C80-1'];
  cam.frame = jpeg;
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, waveform: true });
  const waves = [];
  svc.on('wave', (e) => { if (e.body === 'C80-1' && e.wave) waves.push(e.wave); });
  try {
    svc.startLive();
    assert.ok(await until(() => waves.length > 0), 'a waveform reading arrives');
    assert.ok(close(waves[0]), JSON.stringify(waves[0]));
  } finally { svc.stop(); }
});

// 12. The ATEM link runs in its own thread, which passes on only what ShotReady uses, and only when it
// changes. A thread that cannot start leaves the link on the main thread, working as before.
test('ATEM link: its own thread, real changes only, and the main thread as a fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shotready-atem-'));
  const file = join(dir, 'fake-atem.mjs');
  writeFileSync(file, `import { EventEmitter } from 'node:events';
export const Enums = { VideoMode: { 1: 'P4KHDp25' } };
export class Atem extends EventEmitter {
  state = { settings: { videoMode: 1 }, info: { productIdentifier: 'ATEM Test' }, inputs: { 1: { longName: 'Cam-01' } }, video: { mixEffects: [{ programInput: 1, previewInput: 2 }] } };
  async connect(ip) {
    if (ip !== '10.9.9.9') return;
    setTimeout(() => {
      this.emit('connected');
      for (let i = 0; i < 20; i++) this.emit('stateChanged', this.state, ['audio']);
      this.state.video.mixEffects[0].programInput = 2;
      this.emit('stateChanged', this.state, ['video']);
    }, 5);
  }
  listVisibleInputs(mode) { const m = this.state.video.mixEffects[0]; return [mode === 'program' ? m.programInput : m.previewInput]; }
  async changeProgramInput(input, me) { this.state.video.mixEffects[me].programInput = input; this.emit('stateChanged', this.state, ['video']); }
  async disconnect() {}
  async destroy() {}
}
`);
  const lib = pathToFileURL(file).href;
  const host = new AtemThread({ lib });
  await host.ready;
  const s = host.session();
  let changes = 0;
  s.on('stateChanged', () => changes++);
  const up = new Promise((r) => s.once('connected', r));
  await s.connect('10.9.9.9');
  await up;
  assert.ok(await until(() => changes > 0));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(changes, 1, '21 updates from the switcher, 1 that changes what ShotReady uses');
  assert.deepEqual(s.snapshot().tally.program, [2]);
  host.stop();

  const find = async () => ({ networks: [], found: [] });
  const link = new AtemLink({ thread: () => new AtemThread({ lib }), find });
  await link.start({ ip: '10.9.9.9', search: true });
  assert.ok(await until(() => link.status.connected), 'connected through its own thread');
  assert.equal(link.status.thread, 'own');
  assert.equal(link.data.name, 'ATEM Test');
  // F1's cut goes through the ATEM's own thread and comes back as the new program.
  await link.changeProgram(3010, 0);
  assert.ok(await until(() => link.data.mixEffects[0].program === 3010), 'Media Player 1 is on program');
  await link.disconnect();
  await assert.rejects(link.changeProgram(3020, 0), /not connected/);

  const fallback = new AtemLink({ thread: () => new AtemThread({ lib: pathToFileURL(join(dir, 'missing.mjs')).href }), load: () => import(lib), find });
  await fallback.start({ ip: '10.9.9.9', search: true });
  assert.ok(await until(() => fallback.status.connected), 'connected on the main thread instead');
  assert.equal(fallback.status.thread, 'main');
  assert.match(fallback.status.threadError, /failed to load/);
  await fallback.disconnect();
});

// 13. Monitoring LUTs: a .cube file is checked before it reaches the graphics card, and is kept per gamma.
test('monitoring LUT: .cube files are checked, kept per gamma, and switched on per camera', () => {
  const cube = (n, lines = n ** 3) => ['# made for a test', 'TITLE "Test"', `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1', ...Array(lines).fill('0.5 0.25 1.0')].join('\n');
  const c = parseCube(cube(3));
  assert.equal(c.size, 3);
  assert.equal(c.title, 'Test');
  assert.equal(c.data.length, 81);
  assert.deepEqual([...c.data.slice(0, 3)], [0.5, 0.25, 1]);
  assert.throws(() => parseCube(cube(3, 26)), /needs 27 entries/);
  assert.throws(() => parseCube('LUT_1D_SIZE 1024\n0 0 0'), /1D LUT/);
  assert.throws(() => parseCube('hello'), /Not a 3D LUT/);
  assert.deepEqual(rangesFromName('CinemaGamut_CanonLog3-to-BT709_WideDR_65_FF_Ver.2.0.cube'), { input: 'full', output: 'full' });
  assert.deepEqual(rangesFromName('CanonLog2_to_709_LL.cube'), { input: 'legal', output: 'legal' });
  assert.deepEqual(rangesFromName('my look.cube'), { input: 'full', output: 'full' });

  const svc = service();
  const file = join(svc.dataDir, 'c3.cube');
  writeFileSync(file, cube(3));
  svc.loadLut('clog3_cgamut', file);
  assert.equal(svc.lutsView().luts.clog3_cgamut.name, 'c3.cube');
  assert.equal(svc.lutData('clog3_cgamut').size, 3);
  svc.setLutRange('clog3_cgamut', 'legal', 'full');
  assert.equal(svc.lutData('clog3_cgamut').input, 'legal');
  writeFileSync(file, 'not a LUT');
  assert.throws(() => svc.loadLut('clog3_cgamut', file), /Not a 3D LUT/);
  assert.equal(svc.lutsView().luts.clog3_cgamut.size, 3, 'a bad file leaves the loaded LUT alone');
  assert.deepEqual(svc.setLutOn('C80-1', true), { 'C80-1': true });
  svc.clearLut('clog3_cgamut');
  assert.equal(svc.lutsView().luts.clog3_cgamut, undefined);
  assert.equal(svc.lutData('clog3_cgamut'), null);
});

// 14. Clicking a person the camera detected focuses that person. On MF the focus guide still shows
// and a click only moves it.
test('people: a click picks the person, AF frame on Auto is offered a type, and MF keeps its focus guide', async () => {
  const meta = {
    fguide: [{ status: true, level: 1, angle: 12, dir: 'behind', pos: { x: 5000, y: 5000, w: 1000, h: 1750 } }],
    detect: [{ type: 'face', track: true, pos: { x: 3600, y: 4300, w: 900, h: 1400 } }, { type: 'face', track: false, pos: { x: 7000, y: 4500, w: 800, h: 1300 } }],
  };
  const f = normalizeFocus(meta);
  assert.equal(f.guide, true, 'the focus guide is read as before');
  assert.equal(f.focused, false);
  assert.deepEqual(f.box, { x: 0.45, y: 0.4125, w: 0.1, h: 0.175 });
  assert.deepEqual(f.people.map((p) => [p.track, p.box.x]), [[true, 0.315], [false, 0.66]]);
  assert.deepEqual(normalizeFocus({ fguide: meta.fguide }).people, [], 'no detection, no people');

  const cam = sim.bodies['C80-3'];
  cam.info = { ...cam.info, 'c.1.focus.frame.1': 'auto' };
  const svc = service();
  await svc.check({ force: true });
  assert.deepEqual(await svc.setFocusFrame('C80-3', 0.7, 0.45, { person: true }), { needFrame: true, offer: 'zone' });
  assert.deepEqual(cam.controls, [], 'nothing is sent: a 1-Shot AF would focus whoever the camera chose');
  const done = await svc.setFocusFrame('C80-3', 0.7, 0.45, { person: true, frame: 'zone' });
  assert.equal(done.focused, true);
  assert.deepEqual(cam.controls, [{ 'c.1.focus.frame.1': 'zone' }, { 'c.1.focus.frame.1.x': '6999', 'c.1.focus.frame.1.y': '4500' }, { 'c.1.focus.action': 'one_shot' }]);

  // Lens on MF: the click moves the focus guide onto the person, and does no AF.
  cam.controls = [];
  cam.info = { ...cam.info, 'c.1.lens.focus': 'mf', 'c.1.focus.frame.1': 'spot' };
  await svc.check({ force: true });
  const mf = await svc.setFocusFrame('C80-3', 0.315, 0.43, { person: true });
  assert.deepEqual([mf.placed, mf.focused], [true, false]);
  assert.deepEqual(cam.controls, [{ 'c.1.focus.frame.1.x': '3150', 'c.1.focus.frame.1.y': '4300' }]);
});

// 15. The keyboard and the switcher: F1 / F2 cut a media player to program from the Mixer seat only,
// A / D step Kelvin, and the laptop's video input never drives a camera's tally.
test('keys: F1 cut in Mixer mode only, A and D step Kelvin, the laptop input has no tally', async () => {
  const atem = new FakeAtemLink({ modeName: 'P4KHDp25', modeLabel: '2160p25', inputs: { 1: 'Cam-01', 2: 'Cam-02', 3: 'Cam-03', 3010: 'Media Player 1', 3020: 'Media Player 2' }, mixEffects: [{ program: 1, preview: 2 }] });
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, atem });
  await svc.assignInOrder();
  // F1: on preview only, program untouched. Shift+F1: cut to program.
  assert.deepEqual(await svc.cutMediaPlayer(1), { input: 3010, name: 'Media Player 1', to: 'preview' });
  assert.deepEqual([atem.data.mixEffects[0].program, atem.data.mixEffects[0].preview], [1, 3010]);
  assert.deepEqual(await svc.cutMediaPlayer(1, 'program'), { input: 3010, name: 'Media Player 1', to: 'program' });
  assert.equal(atem.data.mixEffects[0].program, 3010);
  svc.setKeyMode('assistant');
  await assert.rejects(svc.cutMediaPlayer(2), /F2 works only in Mixer mode/);
  await assert.rejects(svc.cutMediaPlayer(2, 'program'), /Shift\+F2 works only in Mixer mode/);
  assert.equal(atem.data.mixEffects[0].program, 3010, 'nothing was changed');

  // Kelvin: one step up the camera's own list.
  const cam = sim.bodies['C80-1'];
  cam.controls = [];
  assert.deepEqual(await svc.stepKelvin(1, 'C80-1'), { body: 'C80-1', kelvin: '6500 K' });
  assert.deepEqual(cam.controls, [{ 'c.1.wb.kelvin': '6500' }]);
  cam.info = { ...cam.info, 'c.1.wb': 'auto' };
  await svc.check({ force: true });
  await assert.rejects(svc.stepKelvin(-1, 'C80-1'), /not on Kelvin/);

  // The laptop's input: a label that would default to it has no input, and a clash is refused.
  svc.cfg.laptopVideo = { atemInput: 2 };
  svc.cfg.locations[1] = { label: 'Cam-02' }; // no input set: Cam-02 would be input 2
  assert.equal(svc.atemInputOf(svc.findLocation('Cam-02')), 0);
  assert.equal(svc.atemInputOf(svc.findLocation('Cam-01')), 1);
  const settings = svc.settingsView();
  const locations = settings.locations.map((l, i) => ({ ...l, atemInput: i === 0 ? 7 : l.atemInput }));
  assert.throws(() => svc.saveSettings({ ...settings, locations, laptopVideo: { atemInput: 7 } }), /Cam-01 and the laptop video point at the same ATEM input \(7\)/);
  svc.stop();
});

// 16. Copying settings, ISO above Base ISO, saturation, and the settings list.
test('copy settings, ISO above Base ISO, saturation and the settings list', async () => {
  const plan = copyPlan(goodCamera({ 'c.1.me.iso': '1600', 'c.1.wb.kelvin': '4300', 'c.1.me.diaphragm': '400' }), goodCamera({ 'c.1.wb': 'auto' }));
  assert.deepEqual(plan.map((r) => r.name), ['White balance', 'Kelvin', 'ISO'], 'mode before value; iris is never copied');

  const from = sim.bodies['C80-2'], to = sim.bodies['C80-3'];
  from.info = { ...from.info, 'c.1.me.iso': '1600', 'c.1.nd.filter': '400' };
  to.controls = [];
  const svc = service();
  await svc.check({ force: true });
  const preview = await svc.copyPreview('C80-2', 'C80-3');
  assert.deepEqual(preview.rows.map((r) => [r.name, r.now, r.from]), [['ISO', '800', '1600'], ['ND', '2', '400']]);
  const done = await svc.copyApply('C80-2', 'C80-3', ['c.1.me.iso']);
  assert.deepEqual(done, { applied: ['ISO'], failed: [] });
  assert.deepEqual(to.controls, [{ 'c.1.me.iso': '1600' }], 'only what was ticked');

  const info = goodCamera({ 'c.1.me.iso': '6400' });
  assert.deepEqual([essentials(info, summarize(info), {}).isoOver, essentials(info, summarize(info), {}).baseIso], [true, 3200]);
  const sat = goodCamera({ 'c.1.colormatrix.saturation': '0', 'c.1.colormatrix.saturation.min': '-50', 'c.1.colormatrix.saturation.max': '50' });
  assert.equal(cameraControls(sat).find((c) => c.name === 'Saturation')?.key, 'c.1.colormatrix.saturation');
  assert.equal(cameraControls(goodCamera()).find((c) => c.name === 'Saturation'), undefined);

  const path = await svc.saveSettingsList('C80-1');
  assert.match(readFileSync(path, 'utf8'), /c\.1\.gamma=clog2_cgamut/);
  assert.match(readFileSync(path, 'utf8'), /# metadata \(meta\.cgi, one sample\)\r\n[^#]*version=3\.0\.0/, 'a metadata sample is saved too');
});

// 17. Pre-processing's MP4 files: what is written reads back the same, the sound's description is kept
// as it was, and the codec strings WebCodecs needs come out right; a real clip is read too.
test('MP4: written and read back the same, sound kept, codec strings right', async () => {
  let file = new Uint8Array(0);
  const write = async (b, pos) => {
    if (pos === null) { const n = new Uint8Array(file.length + b.length); n.set(file); n.set(b, file.length); file = n; } else file.set(b, pos);
  };
  const w = new Mp4Writer(write);
  await w.start();
  const avcC = Uint8Array.from([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 4, 0x68, 0xee, 0x3c, 0x80]);
  const v = w.addTrack({ kind: 'video', timescale: 25000, width: 640, height: 360, entry: avcEntry(640, 360, avcC), lastDuration: 1000 });
  const frames = Array.from({ length: 30 }, (_, i) => Uint8Array.from({ length: 100 + i }, (__, k) => (k * 7 + i) & 255));
  for (const [i, f] of frames.entries()) await w.addSample(v, f.slice(), { dts: i * 1000, key: i % 10 === 0 });
  const sound = Uint8Array.from([0, 0, 0, 16, 0x6d, 0x70, 0x34, 0x61, 1, 2, 3, 4, 5, 6, 7, 8]);
  const a = w.addTrack({ kind: 'audio', timescale: 48000, entry: sound, lastDuration: 1024 });
  for (let i = 0; i < 20; i++) await w.addSample(a, Uint8Array.of(i, i, i), { dts: i * 1024 });
  await w.finish();
  const r = await readMp4(async (o, l) => file.slice(o, o + l), file.length);
  assert.equal(r.video.codec, 'avc1.640028');
  assert.deepEqual([r.video.width, r.video.height, r.video.count, r.video.dts[29], r.video.durations[29]], [640, 360, 30, 29000, 1000]);
  assert.deepEqual([...Array(30).keys()].filter((i) => r.video.isKey(i)), [0, 10, 20]);
  assert.ok(frames.every((f, i) => Buffer.compare(Buffer.from(file.slice(r.video.offsets[i], r.video.offsets[i] + r.video.sizes[i])), Buffer.from(f)) === 0), 'every frame reads back');
  assert.deepEqual([...r.audio.entry], [...sound], 'the sound description is kept byte for byte');
  assert.equal(codecString('hvc1', Uint8Array.from([1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120])), 'hvc1.1.6.L120.90');
  await assert.rejects(readMp4(async (o, l) => Uint8Array.from({ length: l }, () => 0), 100), /not an MP4/);

  const clip = readFileSync('test/fixtures/bars.mp4');
  const c = await readMp4(async (o, l) => clip.subarray(o, o + l), clip.length);
  assert.deepEqual([c.video.codec.slice(0, 5), c.video.count, c.audio.entryType], ['avc1.', 50, 'Opus']);
});

test('power: a C50 on USB-C is outside power, only a battery source is battery, and changes are logged', () => {
  const p = (over) => powerOf({ 's.power.volt': '', 's.power.percent': '', ...over });
  assert.deepEqual([p({ 's.power.source': 'dc', 's.power.volt': '195' }).text, p({ 's.power.source': 'dc' }).battery], ['DC 19.5 V', false]);
  // A C50 has no DC input: whatever it calls USB-C power is not the battery.
  for (const source of ['usb', 'usbpd', 'usb_pd', 'pd', 'USB']) assert.equal(p({ 's.power.source': source }).battery, false, source);
  assert.equal(p({ 's.power.source': 'usbpd', 's.power.volt': '200', 's.power.percent': '80' }).text, 'USB-C 20 V  ·  battery 80%');
  assert.equal(p({ 's.power.source': 'usb', 's.power.volt': '9999' }).text, 'USB-C', 'a voltage that makes no sense is left out');
  assert.deepEqual(p({ 's.power.source': 'battery', 's.power.percent': '62' }), { battery: true, source: 'battery', percent: '62', text: 'Battery 62%' });
  assert.equal(p({ 's.power.source': 'something' }).text, 'SOMETHING', 'an unknown source is shown as reported, not as battery');
  assert.equal(p({}), null);

  // Low battery is only a warning while running on it: on USB-C it is charging.
  const battery = (source) => checkCamera(summarize(goodCamera({ 's.power.source': source, 's.power.percent': '20' })), {}, PROFILES['4K25'], DEFAULT_STANDARDS).find((r) => r.check === 'Battery');
  assert.equal(battery('usbpd'), undefined);
  assert.equal(battery('battery').status, 'yellow');

  const logs = [];
  const svc = { powerSeen: {}, log: (level, text) => logs.push([level, text]) };
  const note = (source) => ShotReadyService.prototype.notePower.call(svc, 'C50-1', p({ 's.power.source': source }));
  note('dc'); note('dc');
  assert.equal(logs.length, 0, 'plain DC on first sight is not logged');
  note('battery'); note('usbpd');
  svc.powerSeen = {}; note('usbpd');
  assert.deepEqual(logs, [
    ['red', 'C50-1: now on its battery: Battery (the camera reports battery)'],
    ['green', 'C50-1: back on outside power: USB-C (the camera reports usbpd)'],
    ['info', 'C50-1: power USB-C (the camera reports usbpd)'],
  ]);
});

test('RTMP: commands, chunks, addresses, and a stream that arrives whole', async () => {
  assert.deepEqual(amfDecode(amfEncode('connect', 1, { app: 'live2', n: 2.5, ok: true, none: null }, null)), ['connect', 1, { app: 'live2', n: 2.5, ok: true, none: null }, null]);
  // Chunks: a long message cut up, a long timestamp, and two messages arriving a byte at a time.
  const big = Buffer.alloc(10000, 7);
  const wire = Buffer.concat([
    chunkMessage({ csid: 6, type: MSG.VIDEO, streamId: 1, timestamp: 0x1234567, payload: big }, 4096),
    chunkMessage({ csid: 4, type: MSG.AUDIO, streamId: 1, timestamp: 40, payload: Buffer.from([1, 2, 3]) }, 4096),
  ]);
  const r = new ChunkReader();
  r.chunkSize = 4096;
  const got = [];
  for (const byte of wire) got.push(...r.push(Buffer.from([byte])));
  assert.deepEqual(got.map((m) => [m.type, m.timestamp, m.payload.length]), [[MSG.VIDEO, 0x1234567, 10000], [MSG.AUDIO, 40, 3]]);
  assert.ok(got[0].payload.equals(big));

  assert.deepEqual(parseRtmpUrl('rtmps://a.rtmps.youtube.com/live2', ' abcd-1234 '), { secure: true, host: 'a.rtmps.youtube.com', port: 443, app: 'live2', key: 'abcd-1234', tcUrl: 'rtmps://a.rtmps.youtube.com/live2' });
  assert.equal(parseRtmpUrl('rtmp://server:1936/app/inst/KEY').key, 'KEY', 'a key left at the end of the address is used');
  assert.equal(parseRtmpUrl('rtmp://server:1936/app/inst/KEY').app, 'app/inst');
  assert.throws(() => parseRtmpUrl('https://youtube.com', 'k'), /rtmp:\/\/server\/app/);

  // A stream to the test server: the setup, the pictures and the sound all arrive, in order.
  const server = new RtmpTestServer({ key: 'right' });
  await server.listen();
  await assert.rejects(new RtmpPublisher({ url: server.url, key: 'wrong' }).connect(), /stream key was not accepted/);
  const p = await new RtmpPublisher({ url: server.url, key: 'right' }).connect();
  p.metadata({ width: 1280, height: 720, framerate: 25 });
  p.videoConfig(new Uint8Array([1, 0x64, 0, 0x1f, 0xff]));
  p.audioConfig(new Uint8Array([0x11, 0x90]));
  for (let i = 0; i < 50; i++) {
    p.video(i * 40, Buffer.alloc(3000 + i, i), i % 25 === 0);
    p.audio(i * 40, Buffer.alloc(200, i));
  }
  await new Promise((res) => setTimeout(res, 300));
  const st = server.stats;
  assert.deepEqual([st.publishing, st.app, st.key, st.meta?.width, st.frames, st.keyFrames, st.audioFrames, st.lastMs, st.backwards], [true, 'live', 'right', 1280, 50, 2, 50, 1960, 0]);
  assert.deepEqual([...st.audioConfig], [0x11, 0x90]);
  // A connection that drops is reported, so the stream can connect again.
  const closed = new Promise((res) => p.once('close', res));
  server.sock.destroy();
  assert.match(await closed, /closed/);
  await assert.rejects(new RtmpPublisher({ url: 'rtmp://127.0.0.1:9/live', key: 'k', connectMs: 3000 }).connect(), /refused|reached/);
  await server.close();
});

test('SDI output: the cameras must match the ATEM\'s own video mode, and a settable resolution is offered', async () => {
  assert.equal(atemVideoFormat('P1080p25'), '1920x1080:25000:P');
  assert.equal(atemVideoFormat('P4KHDp25'), '3840x2160:25000:P');
  assert.equal(atemVideoFormat('P1080p5994'), '1920x1080:59940:P');
  assert.equal(atemVideoFormat('N1080i50'), '1920x1080:50000:I');
  assert.equal(atemVideoFormat('weird'), null);

  // Constellation at 1080p25: 1080p25 cameras pass, a 2160p25 one is red for the ATEM's format.
  const atem = new FakeAtemLink({ modeName: 'P1080p25', modeLabel: '1080p25', inputs: { 1: 'Cam-01' }, mixEffects: [{ program: 5, preview: 6 }] });
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, atem });
  await svc.assignInOrder();
  await svc.setSwitcher('constellation');
  let r = await svc.setProfile('HD25');
  assert.match(find(rowsFor(r, 'Cam-01'), 'SDI output').detail, /^3840x2160 25p but the ATEM \(1080p25\) needs 1920x1080 25p$/);
  for (const b of Object.values(sim.bodies)) b.info = { ...b.info, 'f.output1.videoinfo': '1920x1080:25000:P' };
  r = await svc.check({ force: true });
  assert.equal(find(rowsFor(r, 'Cam-01'), 'SDI output').status, 'green');
  for (const b of Object.values(sim.bodies)) b.info = { ...b.info, 'f.output1.videoinfo': '3840x2160:25000:P' };
  await svc.check({ force: true });

  // A camera with no resolution setting gets SDI output listed in the default settings, to set by
  // hand; one with a resolution setting gets it sent with the rest.
  assert.equal(resolutionControl(sim.bodies['C80-1'].info), null);
  let plan = svc.defaultsPreview().targets.find((t) => t.body === 'C80-1');
  assert.equal(plan.changes.find((c) => c.name === 'SDI output').supported, false);
  const info = { 'c.1.rec.resolution': '3840x2160', 'c.1.rec.resolution.list': '3840x2160,1920x1080', 'f.rec.media1.videoinfo.list': '3840x2160,1920x1080' };
  assert.equal(resolutionControl(info).key, 'c.1.rec.resolution', 'never a media slot');
  assert.equal(resolutionFor(resolutionControl(info), '1920x1080:25000:P'), '1920x1080');
  assert.equal(resolutionFor({ list: ['4k_uhd', 'fhd'] }, '3840x2160:25000:P'), '4k_uhd');
  assert.deepEqual(cameraControls(info).find((c) => c.name === 'Resolution').options.map((o) => o.value), ['3840x2160', '1920x1080']);
  sim.bodies['C80-1'].info = { ...sim.bodies['C80-1'].info, ...info };
  await svc.check({ force: true });
  plan = svc.defaultsPreview().targets.find((t) => t.body === 'C80-1');
  assert.deepEqual(plan.steps.find((c) => c.name === 'SDI output'), { ...plan.steps.find((c) => c.name === 'SDI output'), key: 'c.1.rec.resolution', value: '1920x1080', supported: true });
  assert.equal(plan.manual.length, 0);
});

test('phone view: the key is required, the essentials are sent live, pictures are relayed at a lower rate', async () => {
  const { MobileServer, mobileView, partSplitter, newMobileKey } = await import('../src/core/mobile.mjs');
  const { FeedServer } = await import('../src/core/feedserver.mjs');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  assert.match(newMobileKey(), /^[a-hjkmnp-z2-9]{8}$/);

  // The essentials, from a check result.
  const result = {
    time: '2026-11-20T10:00:00.000Z', reds: 1, yellows: 0, profileLabel: '2160p25',
    labels: [
      { label: 'Cam-01', body: 'C80-1', online: true, tally: { program: [1], preview: [] }, summary: { model: 'EOS C80', lens: 'RF70-200mm F2.8 L IS USM', gamma: 'clog2_cgamut', output: '1920x1080:25000:P' },
        essentials: { iso: '6400', isoOver: true, baseIso: 3200, shutter: '1/50', aperture: 'F2.8', wb: '5600K', digitalIS: 'OFF' },
        results: [{ status: 'red', check: 'SDI output', detail: '1920x1080 25p but the ATEM (2160p25) needs 3840x2160 25p' }, { status: 'green', check: 'Gamma' }] },
      { label: 'Cam-02', body: null, results: [] },
    ],
    spares: [{ body: 'C50-8', online: true, summary: { model: 'EOS C50', lens: 'RF28-70mm F2 L USM', output: '3840x2160:25000:P' }, essentials: {}, results: [] }, { body: 'C80-9', online: false }],
  };
  const v = mobileView({ result, atem: { connected: true, modeLabel: '2160p25' }, focus: { 'C80-1': { guide: true, focused: false } }, waves: { 'C80-1': { peak: 100, avg: 30 } } });
  assert.deepEqual(v.cams.map((c) => [c.label, c.body, c.spare]), [['Cam-01', 'C80-1', false], ['Cam-02', null, false], [null, 'C50-8', true]], 'labels, then the spares that are online');
  const c1 = v.cams[0];
  assert.deepEqual([c1.program, c1.preview, c1.iso, c1.isoOver, c1.baseIso, c1.iris, c1.sdi, c1.focus, c1.lens], [true, false, '6400', true, 3200, 'F2.8', '1920x1080 25p', 'out', 'RF70-200mm F2.8']);
  assert.match(c1.sdiBad, /needs 3840x2160/);
  assert.deepEqual([c1.reds, c1.wfm], [['SDI output'], { peak: 100, avg: 30 }]);

  // The splitter puts parts back together across any chunking.
  const feed = new FeedServer();
  const base = await feed.start();
  const parts = [];
  const split = partSplitter((p) => parts.push(p.toString('latin1')));
  const jpeg = (n) => Buffer.from(`\xff\xd8frame${n}\xff\xd9`, 'latin1');
  const one = (n) => Buffer.concat([Buffer.from(`--shotreadyframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg(n).length}\r\n\r\n`), jpeg(n), Buffer.from('\r\n')]);
  const stream = Buffer.concat([one(1), one(2), one(3)]);
  for (let i = 0; i < stream.length; i += 7) split(stream.subarray(i, i + 7));
  assert.deepEqual(parts.map((p) => /frame(\d)/.exec(p)[1]), ['1', '2', '3']);

  let view = v;
  const key = 'abcd2345';
  const srv = new MobileServer({ dir: fileURLToPath(new URL('../src/renderer', import.meta.url)), view: () => view, feedBase: async () => ({ 'C80-1': base }), key: () => key });
  const port = await srv.start(0);
  const url = `http://127.0.0.1:${port}/m/${key}/`;
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/m/wrongkey/view.json`)).status, 404, 'a wrong key gets nothing');
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
    assert.equal((await fetch(url, { method: 'POST' })).status, 404, 'nothing but GET');
    const page = await fetch(url);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(await page.text(), /<script src="mobile\.js">/);
    assert.equal((await (await fetch(`${url}view.json`)).json()).cams[0].label, 'Cam-01');
    assert.ok(srv.urls().some((u) => u.url === `http://localhost:${port}/m/${key}/`));

    // Live updates: the view on connecting, then each change.
    const ac = new AbortController();
    const es = await fetch(`${url}events`, { signal: ac.signal });
    const reader = es.body.getReader();
    const read = async (re) => { let t = ''; while (!re.test(t)) t += new TextDecoder().decode((await reader.read()).value); return t; };
    assert.match(await read(/"Cam-01"/), /event: view/);
    assert.equal(srv.viewers(), 1);
    view = { ...v, reds: 5 };
    srv.update();
    assert.match(await read(/"reds":5/), /"reds":5/);
    ac.abort();

    // Pictures: relayed from the local picture stream, at no more than the rate asked for.
    const got = [];
    const pic = await fetch(`${url}feed/C80-1.mjpeg?fps=2`);
    assert.match(pic.headers.get('content-type'), /multipart\/x-mixed-replace; boundary=shotreadyframe/);
    const pr = pic.body.getReader();
    const pump = (async () => { const sp = partSplitter((p) => got.push(/frame(\d+)/.exec(p.toString('latin1'))[1])); for (;;) { const { done, value } = await pr.read(); if (done) return; sp(Buffer.from(value)); } })().catch(() => {});
    await sleep(100);
    for (let n = 1; n <= 20; n++) { feed.push('C80-1', jpeg(n)); await sleep(50); } // 20 fps for a second
    await sleep(600);
    pr.cancel().catch(() => {});
    await pump;
    assert.ok(got.length >= 1 && got.length <= 4, `about 2 frames a second, not 20 (${got.length})`);
    assert.equal(Number(got.at(-1)) >= 15, true, 'and always the latest frame');
    assert.equal((await fetch(`${url}feed/C99-9.mjpeg`)).status, 404, 'no such camera');
  } finally {
    srv.stop();
    feed.stop();
  }
  assert.equal(srv.running, false);
});

test('tally lamps: a cut lights only the cameras it involves, a moment of the ATEM never flashes a lamp, a lamp changed elsewhere is put right', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const atem = new FakeAtemLink({ modeName: 'P4KHDp25', modeLabel: '2160p25', inputs: { 1: 'Cam-01', 2: 'Cam-02', 3: 'Cam-03' }, mixEffects: [{ program: 1, preview: 2 }], tally: { program: [1], preview: [2] } });
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, atem });
  const logs = [];
  svc.on('log', (e) => logs.push(e.text));
  await svc.assignInOrder();
  svc.liveEnabled = true; // the lamps follow the ATEM only while live; no camera threads are needed here
  await svc.check({ force: true });
  await sleep(150);
  const lamp = (id) => { const i = sim.bodies[id].info; return i['f.tally'] === 'off' ? 'off' : i['f.tally.mode']; };
  assert.deepEqual(['C80-1', 'C80-2', 'C80-3'].map(lamp), ['program', 'preview', 'off']);
  const sent = () => Object.fromEntries(['C80-1', 'C80-2', 'C80-3'].map((id) => [id, sim.bodies[id].controls.filter((c) => 'f.tally' in c).map((c) => (c['f.tally'] === 'off' ? 'off' : c['f.tally.mode']))]));
  for (const b of Object.values(sim.bodies)) b.controls = [];

  // A cut as the ATEM reports it: program first, preview in the next packet.
  atem.set({ mixEffects: [{ program: 2, preview: 2 }], tally: { program: [2], preview: [2] } });
  await sleep(20);
  atem.set({ mixEffects: [{ program: 2, preview: 1 }], tally: { program: [2], preview: [1] } });
  await sleep(150);
  assert.deepEqual(sent(), { 'C80-1': ['preview'], 'C80-2': ['program'], 'C80-3': [] }, 'straight from red to green, and nothing to the camera not involved');

  // The ATEM shows every camera on air for a moment (a key, SuperSource or transition): no lamp moves.
  for (const b of Object.values(sim.bodies)) b.controls = [];
  atem.set({ mixEffects: [{ program: 2, preview: 1 }], tally: { program: [1, 2, 3], preview: [1] } });
  await sleep(30);
  atem.set({ mixEffects: [{ program: 2, preview: 1 }], tally: { program: [2], preview: [1] } });
  await sleep(150);
  assert.deepEqual(sent(), { 'C80-1': [], 'C80-2': [], 'C80-3': [] });
  assert.ok(logs.some((t) => /less than 2 frames: C80-1 program, C80-3 program/.test(t)), logs.join('\n'));

  // On air only through a key that stays: the lamp follows, two frames later.
  atem.set({ mixEffects: [{ program: 2, preview: 1 }], tally: { program: [2, 3], preview: [1] } });
  await sleep(30);
  assert.equal(lamp('C80-3'), 'off', 'not yet');
  await sleep(150);
  assert.equal(lamp('C80-3'), 'program');
  assert.ok(logs.some((t) => /^Tally \(ATEM program 2\+3, preview 1\): C80-3 program$/.test(t)), logs.join('\n'));
  atem.set({ mixEffects: [{ program: 2, preview: 1 }], tally: { program: [2], preview: [1] } });
  await sleep(150);
  assert.equal(lamp('C80-3'), 'off');

  // Something else lights C80-3: the next check says so and sets it back.
  sim.bodies['C80-3'].info = { ...sim.bodies['C80-3'].info, 'f.tally': 'on', 'f.tally.mode': 'program' };
  await svc.check({ force: true });
  await sleep(150);
  assert.equal(lamp('C80-3'), 'off');
  assert.ok(logs.some((t) => /C80-3: tally lamp found showing program on the camera, but ShotReady had set it to off/.test(t)));

  // Settings: tally lamps no longer follow the ATEM. The lit lamps go out, and cuts send nothing.
  const settings = svc.settingsView();
  await svc.saveSettings({ ...settings, tallyFromAtem: false });
  await sleep(150);
  assert.deepEqual(['C80-1', 'C80-2', 'C80-3'].map(lamp), ['off', 'off', 'off']);
  for (const b of Object.values(sim.bodies)) b.controls = [];
  atem.set({ mixEffects: [{ program: 3, preview: 2 }], tally: { program: [3], preview: [2] } });
  await sleep(150);
  assert.deepEqual(sent(), { 'C80-1': [], 'C80-2': [], 'C80-3': [] });
  await svc.saveSettings({ ...svc.settingsView(), tallyFromAtem: true });
  await sleep(150);
  assert.deepEqual(['C80-1', 'C80-2', 'C80-3'].map(lamp), ['off', 'preview', 'program']);
  svc.stop();
});

test('Base ISO keys and the picked camera: Ctrl+W / Ctrl+S step Base ISO, in either mode, never on a camera on program', async () => {
  const atem = new FakeAtemLink({ modeName: 'P4KHDp25', modeLabel: '2160p25', inputs: { 1: 'Cam-01', 2: 'Cam-02', 3: 'Cam-03' }, mixEffects: [{ program: 1, preview: 2 }] });
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, atem });
  await svc.assignInOrder();
  await svc.check({ force: true });
  const sent = (id) => sim.bodies[id].controls.map((c) => c['c.1.me.baseiso']).filter(Boolean);
  for (const b of Object.values(sim.bodies)) b.controls = [];

  // Mixer, nothing picked: the camera on preview (C80-2), up and down the camera's list, Auto left out.
  assert.deepEqual(await svc.stepBaseIso(1), { body: 'C80-2', baseIso: 12800 });
  await assert.rejects(svc.stepBaseIso(1), /already at its highest Base ISO/, 'stepped from the value just sent');
  assert.deepEqual(await svc.stepBaseIso(-1), { body: 'C80-2', baseIso: 3200 });
  assert.deepEqual(await svc.stepBaseIso(-1), { body: 'C80-2', baseIso: 800 });
  await assert.rejects(svc.stepBaseIso(-1), /already at its lowest Base ISO/);
  assert.deepEqual(sent('C80-2'), ['iso12800_12db', 'iso3200_12db', 'iso800_12db']);

  // Mixer, a camera picked with the number pad: the keys act on it, ISO included; never one on program.
  assert.deepEqual(await svc.stepBaseIso(1, 'C80-3'), { body: 'C80-3', baseIso: 12800 });
  assert.equal((await svc.stepIso(1, 'C80-3')).body, 'C80-3');
  await assert.rejects(svc.stepBaseIso(1, 'C80-1'), /C80-1 is on program, so its Base ISO was not changed/);
  await assert.rejects(svc.stepIso(1, 'C80-1'), /C80-1 is on program, so its ISO was not changed/);
  assert.deepEqual(sent('C80-1'), []);

  // Assistant: the picked camera only, and none on program.
  svc.setKeyMode('assistant');
  await assert.rejects(svc.stepBaseIso(1), /Pick a camera first/);
  await assert.rejects(svc.stepBaseIso(1, 'C80-1'), /Assistant mode: C80-1 is live/);
  sim.bodies['C80-2'].info = { ...sim.bodies['C80-2'].info, 'c.1.me.baseiso': 'auto' };
  await svc.check({ force: true });
  svc.baseIsoSent = {}; // the value sent a moment ago is otherwise stepped from, as the camera's report can lag
  await assert.rejects(svc.stepBaseIso(1, 'C80-2'), /Base ISO is on Auto/);
  svc.stop();
});

test('sensor mode: shown and changed where the camera offers it, never on a camera on program; nothing made up where it does not', async () => {
  // Found by name and by its values, whatever the key is called.
  assert.deepEqual(sensorControl({ 'c.1.sensor.mode': 's35', 'c.1.sensor.mode.list': 'full,s35,s16' }), { key: 'c.1.sensor.mode', value: 's35', list: ['full', 's35', 's16'] });
  assert.equal(sensorControl({ 'c.1.imager.area': 'ff', 'c.1.imager.area.list': 'ff,super35' }).key, 'c.1.imager.area');
  assert.equal(sensorControl({ 'c.1.sensor.cleaning': 'off', 'c.1.sensor.cleaning.list': 'full,s35' }), null, 'not a sensor cleaning setting');
  assert.equal(sensorControl({ 'c.1.gamma': 'clog2_cgamut', 'c.1.gamma.list': 'clog2_cgamut,canon709_bt709' }), null);
  assert.equal(sensorControl(goodCamera()), null, 'a C80 as read on 1.0.6.1 reports none');
  assert.deepEqual(['full', 'ff', 'full_frame', 's35', 'super35', 'crop', 's16'].map(sensorText), ['Full frame', 'Full frame', 'Full frame', 'Super 35', 'Super 35', 'Super 35', 'Super 16']);
  assert.equal(essentials(goodCamera(SIM_SENSOR('s35')), summarize(goodCamera(SIM_SENSOR('s35'))), {}).sensor, 'Super 35');
  assert.equal(essentials(goodCamera(), summarize(goodCamera()), {}).sensor, null, 'not reported: nothing shown');

  // Adjust: the camera's own choices; a camera on program is refused.
  const atem = new FakeAtemLink({ modeName: 'P4KHDp25', modeLabel: '2160p25', inputs: { 1: 'Cam-01', 2: 'Cam-02', 3: 'Cam-03' }, mixEffects: [{ program: 1, preview: 2 }] });
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, atem });
  for (const id of ['C80-1', 'C80-2']) sim.bodies[id].info = { ...sim.bodies[id].info, ...SIM_SENSOR('full') };
  await svc.assignInOrder();
  await svc.check({ force: true });
  const ctl = svc.lastResult.labels.find((l) => l.body === 'C80-2').controls.find((c) => c.name === 'Sensor mode');
  assert.deepEqual(ctl.options.map((o) => o.text), ['Full frame', 'Super 35', 'Super 16']);
  for (const b of Object.values(sim.bodies)) b.controls = [];
  await svc.setControl('C80-2', 'sim.sensor.mode', 's35');
  assert.deepEqual(sim.bodies['C80-2'].controls, [{ 'sim.sensor.mode': 's35' }]);
  await svc.check({ force: true });
  assert.equal(svc.lastResult.labels.find((l) => l.body === 'C80-2').essentials.sensor, 'Super 35');
  await assert.rejects(svc.setControl('C80-1', 'sim.sensor.mode', 's35'), /C80-1 is live: changing its sensor mode would change its picture on air/);
  assert.deepEqual(sim.bodies['C80-1'].controls, []);
  assert.equal(svc.lastResult.labels.find((l) => l.body === 'C80-3').controls.some((c) => c.name === 'Sensor mode'), false, 'a camera that does not report it gets no control');
  svc.stop();
});

test('camera login: remembered per camera, so a frame is one request, not two; asked again when the camera says so', async () => {
  const { httpGet, forgetLogins } = await import('../src/core/http.mjs');
  const { createHash } = await import('node:crypto');
  const md5 = (s) => createHash('md5').update(s).digest('hex');
  forgetLogins();
  let hits = 0, nonce = 'n1', scheme = 'digest';
  const srv = http.createServer((req, res) => {
    hits++;
    const a = req.headers.authorization || '';
    const p = {};
    a.replace(/(\w+)="?([^",]+)"?/g, (_, k, v) => { p[k] = v; });
    const good = scheme === 'basic' ? a === `Basic ${Buffer.from('admin:pw').toString('base64')}`
      : a.startsWith('Digest') && p.nonce === nonce && p.response === md5(`${md5(`admin:XC:pw`)}:${nonce}:${p.nc}:${p.cnonce}:auth:${md5(`GET:${req.url}`)}`);
    if (!good) { res.writeHead(401, { 'WWW-Authenticate': scheme === 'basic' ? 'Basic realm="XC"' : `Digest realm="XC", nonce="${nonce}", qop="auth"` }); res.end(); return; }
    res.end('ok');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/-wvhttp-01-/image.cgi`;
  const login = { user: 'admin', pass: 'pw' };
  try {
    const count = async () => { const before = hits; const res = await httpGet(url, login); assert.equal(await res.text(), 'ok'); return hits - before; };
    assert.equal(await count(), 2, 'the first request learns the login');
    assert.equal(await count(), 1, 'then one request each');
    assert.equal(await count(), 1);
    nonce = 'n2'; // the camera's nonce goes stale
    assert.equal(await count(), 2, 'turned away once, then logged in again');
    assert.equal(await count(), 1);
    scheme = 'basic';
    forgetLogins();
    assert.equal(await count(), 2);
    assert.equal(await count(), 1, 'Basic: one request each as well');
    const before = hits;
    assert.equal((await httpGet(url, { user: 'admin', pass: 'wrong' })).status, 401);
    assert.equal((await httpGet(url, { user: 'admin', pass: 'wrong' })).status, 401);
    assert.equal(hits - before, 4, 'a wrong login is not remembered');
  } finally { srv.close(); forgetLogins(); }
});

test('live view budget: 32 shared requests, at most 4 a camera; or a fixed number from Settings', async () => {
  const svc = service();
  svc.framesOn = true;
  const modes = {};
  svc.cams = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`X${i}`, { setMode: (m) => { modes[`X${i}`] = m.parallel; } }]));
  const watch = (n) => { svc.viewers = Object.fromEntries(Array.from({ length: n }, (_, i) => [`X${i}`, 1])); svc.applyViewing(); return modes.X0; };
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(watch), [4, 4, 4, 4, 4, 4, 4, 4], 'up to 8 cameras: 4 each');
  assert.deepEqual([9, 10, 11, 12].map(watch), [3, 3, 2, 2], 'more cameras share the 32');
  const periods = {};
  svc.cams.X0.setMode = (m) => { modes.X0 = m.parallel; periods.p = m.parallel; periods.period = m.periodMs; };
  watch(1);
  assert.equal((1000 * periods.p) / periods.period, 25, 'never more than 25 frames a second from a camera');
  svc.cfg.liveViewParallel = 1;
  assert.equal(watch(2), 1, 'a fixed number from Settings');
  svc.cfg.liveViewParallel = 3;
  assert.equal(watch(8), 3);
  assert.throws(() => svc.saveSettings({ ...svc.settingsView(), liveViewParallel: 9 }), /Automatic or 1 to 4/);
  svc.saveSettings({ ...svc.settingsView(), liveViewParallel: 'auto' });
  assert.equal(svc.cfg.liveViewParallel, undefined);
  svc.cams = {};
  svc.stop();
});

test('IP video: transport stream over UDP, the same in RTP, and H.264 in RTP all come back whole', async () => {
  const { rtpHeader, nalUnits, isKeyframe, avcCodec, tsDemuxer, h264RtpDepacketizer, IpVideoReceiver } = await import('../src/core/ipvideo.mjs');
  const { annexBPictures, tsMuxer, h264RtpPackets, startIpVideoSender } = await import('../src/sim/ipvideo-sender.mjs');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clip = fileURLToPath(new URL('./fixtures/bars.mp4', import.meta.url));
  const pictures = await annexBPictures(clip);
  assert.equal(pictures.length, 50);
  assert.equal(isKeyframe(pictures[0].data), true);
  assert.equal(isKeyframe(pictures[1].data), false);
  assert.equal(avcCodec(pictures[0].data), 'avc1.640c1e');
  assert.deepEqual(nalUnits(pictures[0].data).slice(0, 2).map(([t]) => t), [7, 8], 'SPS and PPS lead a key frame');
  assert.equal(rtpHeader(Buffer.from([0x47, 0, 0, 0])), null, 'a transport stream packet is not RTP');

  // Transport stream: each picture back, with its time.
  const back = [];
  const demux = tsDemuxer((data, pts) => back.push([Buffer.from(data), pts]));
  const mux = tsMuxer();
  pictures.slice(0, 10).forEach((p, i) => demux(mux(p, i * 3600)));
  assert.equal(back.length, 9, 'a picture is handed on when the next starts');
  back.forEach(([data, pts], i) => { assert.deepEqual(data, pictures[i].data); assert.equal(pts, i * 3600); });

  // H.264 in RTP, a large picture split into FU-A fragments.
  const got = [];
  const depack = h264RtpDepacketizer((data, time) => got.push([data, time]));
  let seq = 0;
  pictures.slice(0, 5).forEach((p, i) => {
    const r = h264RtpPackets(p.data, i * 3600, seq, 200);
    seq = r.seq;
    for (const pkt of r.packets) { const h = rtpHeader(pkt); depack(pkt.subarray(h.start, h.end), h.time, h.marker); }
  });
  assert.equal(got.length, 5);
  got.forEach(([data], i) => assert.deepEqual(data, pictures[i].data));

  // Over UDP, the three ways a camera sends it.
  for (const [i, mode] of ['ts', 'ts-rtp', 'h264-rtp'].entries()) {
    const port = 47100 + i;
    const seen = [], stats = [];
    const rx = new IpVideoReceiver({ port, onPicture: (p) => seen.push(p), onStats: (s) => stats.push(s) });
    rx.start();
    await sleep(50);
    const tx = await startIpVideoSender({ port, file: clip, mode });
    await sleep(1300);
    tx.stop();
    rx.stop();
    assert.ok(seen.length >= 20, `${mode}: ${seen.length} pictures`);
    assert.ok(seen.every((p, k) => Buffer.compare(p.data, pictures[k % 50].data) === 0), `${mode}: every picture whole`);
    assert.equal(seen[0].codec, 'avc1.640c1e');
    assert.equal(stats.at(-1).mode, { ts: 'MPEG-TS over UDP', 'ts-rtp': 'MPEG-TS in RTP', 'h264-rtp': 'H.264 in RTP' }[mode]);
  }
});

test('IP video: handed to the window from the last key frame, switched on per camera in Settings, and its stream reported', async () => {
  const { FeedServer } = await import('../src/core/feedserver.mjs');
  const { annexBPictures, startIpVideoSender } = await import('../src/sim/ipvideo-sender.mjs');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clip = fileURLToPath(new URL('./fixtures/bars.mp4', import.meta.url));
  const pictures = await annexBPictures(clip);

  // The hand-off: a window that connects mid-stream gets everything since the last key frame first.
  const views = [];
  const feed = new FeedServer({ onVideoViewers: (_b, n) => views.push(n) });
  const base = await feed.start();
  for (const p of pictures.slice(0, 30)) feed.pushVideo('C80-1', p); // key frames at 0 and 25
  const res = await fetch(`${base}/C80-1.h264`);
  const reader = res.body.getReader();
  let buf = Buffer.alloc(0);
  const parts = [];
  while (parts.length < 6) {
    buf = Buffer.concat([buf, Buffer.from((await reader.read()).value)]);
    while (buf.length >= 13 && buf.length >= 13 + buf.readUInt32BE(0)) {
      const len = buf.readUInt32BE(0);
      parts.push({ key: buf[4] === 1, data: buf.subarray(13, 13 + len) });
      buf = buf.subarray(13 + len);
    }
    if (parts.length === 5) feed.pushVideo('C80-1', pictures[30]);
  }
  assert.deepEqual(parts.map((p) => p.key), [true, false, false, false, false, false], 'starts at the last key frame');
  assert.deepEqual(parts[0].data, pictures[25].data);
  assert.deepEqual(parts[5].data, pictures[30].data, 'then the live pictures');
  assert.equal(feed.videoViewers('C80-1'), 1);
  await reader.cancel();
  feed.stop();

  // Settings: per camera, on or off, a UDP port; checked before anything is saved. Waveform on, as in
  // the app.
  const svc = new ShotReadyService(mkdtempSync(join(tmpdir(), 'shotready-')), { defaultConfig: sim.config({ pollSeconds: 3600 }), dupDelayMs: 1, waveform: true });
  try {
    await svc.assignInOrder();
    svc.startLive();
    await svc.check({ force: true });
    const settings = svc.settingsView();
    assert.throws(() => svc.saveSettings({ ...settings, ipVideo: { 'C80-1': { on: true, port: 80 } } }), /1024 to 65535/);
    assert.throws(() => svc.saveSettings({ ...settings, ipVideo: { 'C80-1': { on: true, port: 47210 }, 'C80-2': { on: true, port: 47210 } } }), /same IP video port \(47210\)/);
    svc.saveSettings({ ...settings, ipVideo: { 'C80-1': { on: true, port: 47210 }, 'C80-2': { on: false, port: 47211 } } });
    assert.deepEqual([svc.ipVideoOf('C80-1'), svc.ipVideoOf('C80-2')], [{ port: 47210 }, null]);
    assert.equal(svc.cams['C80-1'].ipPort, 47210, 'the camera thread listens');
    assert.equal(svc.cams['C80-2'].ipPort, null);
    await svc.check({ force: true });
    assert.deepEqual(svc.lastResult.labels.find((l) => l.body === 'C80-1').ipVideo, { port: 47210 });
    // The camera streams: its thread receives it and the stream is reported.
    const tx = await startIpVideoSender({ port: 47210, file: clip, mode: 'ts' });
    const cam = sim.bodies['C80-1'];
    cam.frame = () => Buffer.from([0xff, 0xd8, 0, 0xff, 0xd9]);
    try {
      assert.ok(await until(() => svc.ipStatus['C80-1']?.fps > 10, 5000), JSON.stringify(svc.ipStatus));
      assert.equal(svc.ipStatus['C80-1'].mode, 'MPEG-TS over UDP');
      // A window watching the IP video: focus data runs, and single pictures for the waveform come
      // 4 times a second (not live, not once a second).
      const { 'C80-1': base } = await svc.feedBase();
      const watcher = await fetch(`${base}/C80-1.h264`);
      assert.ok(await until(() => svc.cams['C80-1'].mode.periodMs === 250 && cam.metaSubs.size === 1), 'IP video watched: 4 waveform pictures a second, and focus data');
      assert.equal(svc.cams['C80-1'].mode.parallel, 1);
      const before = cam.requests;
      await sleep(2000);
      const perSecond = (cam.requests - before) / 2;
      assert.ok(perSecond >= 3 && perSecond <= 6, `about 4 single pictures a second (${perSecond})`);
      await watcher.body.cancel();
      assert.ok(await until(() => svc.cams['C80-1'].mode.periodMs !== 250), 'nobody watching: back to the slow rate');
    } finally { tx.stop(); }
    svc.saveSettings({ ...svc.settingsView(), ipVideo: {} });
    assert.equal(svc.cams['C80-1'].ipPort, null, 'off again: the thread stops listening');
  } finally { svc.stop(); }
});

test('stills to Log: which files, what the copies are called and that nothing is overwritten', async () => {
  const { isStill, stillOutput, stillOutputPath } = await import('../src/core/stills.mjs');
  assert.ok(isStill('a/b/Logo.PNG') && isStill('x.jpeg') && isStill('x.webp') && isStill('x.bmp'));
  assert.ok(!isStill('clip.mp4') && !isStill('notes.txt') && !isStill('noext'));
  assert.deepEqual(stillOutput('p.JPG'), { ext: '.jpg', type: 'image/jpeg' });
  assert.deepEqual(stillOutput('p.webp'), { ext: '.png', type: 'image/png' });
  const taken = new Set([join('d', 'Logo_CLog2.png'), join('d', 'Logo_CLog2-2.png')]);
  assert.equal(stillOutputPath(join('d', 'Logo.png'), null, (p) => taken.has(p)), join('d', 'Logo_CLog2-3.png'));
  assert.equal(stillOutputPath(join('d', 'Photo.jpeg'), 'out', () => false), join('out', 'Photo_CLog2.jpg'));
});

test('keyboard shortcuts: defaults, saved maps made whole, clashes per scope, key names', async () => {
  const k = await import('../src/renderer/keys.js');
  const def = k.defaultKeymap();
  const idx = k.indexKeymap(def);
  assert.equal(idx.app.get('KeyW'), 'isoUp');
  assert.equal(idx.menu.get('KeyW'), 'menuUp', 'the same key can do one thing per scope');
  assert.equal(idx.app.get('Ctrl+KeyW'), 'baseIsoUp');
  assert.equal(idx.app.get('Shift+F1'), 'mp1Program');
  assert.equal(idx.app.get('Numpad0'), 'pick0');
  // Every default is free of clashes within its scope.
  for (const a of k.ACTIONS) for (const c of a.keys) assert.deepEqual(k.clashes(def, a.id, c), [], `${a.id} ${c}`);
  assert.deepEqual(k.clashes(def, 'kelvinUp', 'KeyW'), ['isoUp']);
  assert.deepEqual(k.clashes(def, 'menuEnter', 'KeyW'), ['menuUp']);
  // Saved: bad shortcuts and unknown commands dropped, missing commands on defaults unless taken.
  const r = k.resolveKeymap({ isoUp: ['KeyI', 'Tab', 'nonsense key', 'Alt+F4'], kelvinUp: ['KeyM'], ghost: ['KeyG'] });
  assert.deepEqual(r.isoUp, ['KeyI']);
  assert.deepEqual(r.kelvinUp, ['KeyM']);
  assert.deepEqual(r.menuOpen, [], 'M is taken by Kelvin up, so the default is not added');
  assert.deepEqual(r.isoDown, ['KeyS']);
  assert.ok(!('ghost' in r));
  assert.deepEqual(k.resolveKeymap(null), def);
  assert.equal(k.resolveKeymap({ isoUp: ['KeyA', 'KeyB', 'KeyC', 'KeyE', 'KeyF'] }).isoUp.length, k.MAX_KEYS);
  assert.ok(k.sameKeymap(def, k.resolveKeymap({})));
  // From a key press.
  assert.equal(k.comboOf({ code: 'KeyW', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), 'Ctrl+KeyW');
  assert.equal(k.comboOf({ code: 'ShiftLeft', shiftKey: true }), null);
  assert.equal(k.comboOf({ code: 'KeyW', metaKey: true }), null);
  assert.equal(k.comboName('Ctrl+Alt+Shift+Numpad7'), 'Ctrl+Alt+Shift+Num 7');
  assert.equal(k.comboName('Space'), 'Space');
  assert.equal(k.keyOf({ isoUp: [] }, 'isoUp'), 'no key');
  // Every key on the drawing is named, and each default key is on the drawing.
  const drawn = new Set(k.BOARD.map((b) => b[0]));
  for (const a of k.ACTIONS) for (const c of a.keys) assert.ok(drawn.has(k.splitCombo(c).code), c);
});

test('camera card readings: layout made whole, extras off by default, values the cards need, text', async () => {
  const r = await import('../src/renderer/readings.js');
  const def = r.readingsLayout(null);
  assert.deepEqual(def.order.slice(0, r.BASIC.length), r.BASIC);
  assert.deepEqual(def.hidden, r.EXTRA.map((e) => e.id), 'the more readings start off the cards');
  assert.deepEqual(r.readingKeys(def), [], 'nothing extra sent until a reading is added');
  const mine = r.readingsLayout({ order: ['iris', 'nd', 'raw:c.1.knee.slope', 'raw:c.1.gamma.list', 'bogus', 'sdi'], hidden: ['sdi'] });
  assert.deepEqual(mine.order.slice(0, 4), ['iris', 'nd', 'raw:c.1.knee.slope', 'sdi'], 'unknown and list values dropped');
  assert.ok(mine.hidden.includes('sdi') && !mine.hidden.includes('nd') && mine.hidden.includes('codec'));
  assert.deepEqual(r.readingKeys(mine).sort(), ['c.1.knee.slope', 'c.1.nd.filter']);
  assert.equal(r.extraText('nd', { 'c.1.nd.filter': '0' }), 'OFF');
  assert.equal(r.extraText('zoom', { 'c.1.zoom.mode': 'mag', 'c.1.zoom.mag': '150' }), 'mag 1.5x');
  assert.equal(r.extraText('timecode', { 'f.timecode.frame': 'df' }), 'Drop frame');
  assert.equal(r.extraText('battery', { 's.power.percent': '' }), null, 'empty is not reported');
  assert.equal(r.extraText('raw:c.1.knee.slope', { 'c.1.knee.slope': '0' }), '0');
  assert.equal(r.extraText('raw:x.y', {}), null);
  assert.equal(r.extraLabel('raw:c.1.knee.slope'), 'c.1.knee.slope');
  // A value of the camera's own taken off the card is dropped, not kept hidden.
  assert.ok(!r.readingsLayout({ order: ['raw:c.1.knee'], hidden: ['raw:c.1.knee'] }).order.includes('raw:c.1.knee'));
});
