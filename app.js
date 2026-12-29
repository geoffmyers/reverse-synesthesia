// Reverse Synesthesia: wiring. The camera (or a test pattern, or a video file)
// is drawn to the visible canvas, shrunk to a small analysis canvas, and handed
// to engine.js, which turns it into note events for the built-in synth and for
// Web MIDI. All mapping logic lives in engine.js; all tunables in config.json.

import * as E from './engine.js';
import { Synth } from './synth.js';
import { MidiPort } from './midi.js';

const STORAGE_KEY = 'reverse-synesthesia:settings:v1';
const cfg = await fetch('config.json').then((r) => r.json());
const $ = (id) => document.getElementById(id);

// ---- Settings ---------------------------------------------------------------

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return { ...cfg.defaults, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...cfg.defaults };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private windows and blocked storage: settings simply are not remembered.
  }
}

const state = loadSettings();

function fill(select, entries) {
  select.replaceChildren();
  for (const [value, label] of entries) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    select.appendChild(o);
  }
}

fill($('modeSelect'), Object.entries(cfg.modes).map(([k, m]) => [k, m.label]));
fill($('hueSelect'), Object.entries(cfg.hueMappings).map(([k, m]) => [k, m.label]));
fill($('quantizeSelect'), Object.entries(cfg.quantizeModes));
fill($('rootSelect'), cfg.noteNames.map((n, i) => [String(i), n]));
fill($('scaleSelect'), Object.entries(cfg.scales).map(([k, s]) => [k, s.label]));
fill($('patternSelect'), Object.entries(cfg.arpPatterns));
fill($('divisionSelect'), Object.entries(cfg.divisions));
fill($('waveSelect'), Object.entries(cfg.waveforms));
fill($('roleSelect'), Object.entries(cfg.inputRoles));

const controls = [...document.querySelectorAll('[data-key]')];

function formatValue(key, format) {
  const v = state[key];
  switch (format) {
    case 'note': return E.noteName(v, cfg.noteNames);
    case 'pct': return `${Math.round(v * 100)}%`;
    case 'ms': return `${v} ms`;
    case 's': return v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;
    case 'hz': return v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${v} Hz`;
    case 'bpm': return `${v}`;
    default: return String(v);
  }
}

// The routing selects name what "Mode default" means for the current mode.
function fillMapSelects() {
  const modeMap = cfg.modes[state.mode]?.mapping ?? {};
  for (const target of Object.keys(cfg.mapTargets)) {
    const auto = `Default (${cfg.mapSources[modeMap[target]] ?? '?'})`;
    fill($(`map${target[0].toUpperCase()}${target.slice(1)}Select`),
      [['auto', auto], ...cfg.mapTargets[target].map((src) => [src, cfg.mapSources[src]])]);
  }
}

function renderControls() {
  fillMapSelects();
  for (const el of controls) {
    const key = el.dataset.key;
    if (el.type === 'checkbox') el.checked = !!state[key];
    else el.value = String(state[key]);
  }
  for (const span of document.querySelectorAll('.val[data-for]')) {
    span.textContent = formatValue(span.dataset.for, span.dataset.format);
  }
  const mode = cfg.modes[state.mode];
  $('modeHelp').textContent = mode ? mode.description : '';
  $('arpOn').disabled = state.mode === 'scanner';
  $('cameraRow').classList.toggle('hidden', state.source !== 'camera');
  $('fileRow').classList.toggle('hidden', state.source !== 'file');
  $('midiControls').classList.toggle('hidden', !state.midiOn);
}

// Changing any of these reshapes which slots exist or how they sound, so every
// note is released first rather than left hanging on a slot that is gone.
const STRUCTURAL = new Set(['mode', 'columns', 'gridRows', 'arpOn', 'polyphony', 'quantize', 'midiChannel', 'clockSource', 'inputRole']);
const SYNTH_KEYS = new Set(['synthOn', 'waveform', 'attack', 'release', 'cutoff', 'resonance', 'filterMod', 'glide', 'delayMix', 'volume', 'bpm']);
const MIN_SPAN = 6;

function onSettingChanged(key) {
  if (key === 'lowNote' && state.lowNote > state.highNote - MIN_SPAN) state.highNote = Math.min(108, state.lowNote + MIN_SPAN);
  if (key === 'highNote' && state.highNote < state.lowNote + MIN_SPAN) state.lowNote = Math.max(21, state.highNote - MIN_SPAN);
  if (STRUCTURAL.has(key)) panic();
  if (SYNTH_KEYS.has(key)) applySynthParams();
  if (key === 'source' && running) openSource();
  if (key === 'midiOn') {
    if (state.midiOn) enableMidi();
    else releaseMidi();
  }
}

for (const el of controls) {
  el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
    const key = el.dataset.key;
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (typeof cfg.defaults[key] === 'number') v = Number(v);
    state[key] = v;
    onSettingChanged(key);
    saveSettings();
    renderControls();
  });
}

$('resetDefaults').addEventListener('click', () => {
  panic();
  Object.assign(state, cfg.defaults);
  saveSettings();
  renderControls();
  applySynthParams();
  if (running) openSource();
});

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = `status ${kind}`;
}

// ---- Runtime state ----------------------------------------------------------

const view = $('view');
const vctx = view.getContext('2d');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const keysCanvas = $('keys');
const kctx = keysCanvas.getContext('2d');
const video = $('video');
const ana = document.createElement('canvas');
ana.width = cfg.analysis.width;
ana.height = cfg.analysis.height;
const actx = ana.getContext('2d', { willReadFrequently: true });

let audio = null;
let synth = null;
let running = false;
let stream = null;
let fileUrl = null;

const midi = new MidiPort();
const tracker = new E.SlotTracker();
const arp = new E.Arpeggiator();

let prevGray = null;
let lastImg = null;
let lastStats = { brightness: 0, saturation: 0, hue: 0, vivid: 0 };
let lastGrid = null;
let lastSpot = null;
// What the CCs describe: the whole frame, or the sample in Center sample mode.
let ccStats = lastStats;
let lastCandidates = [];
let monoSource = null;
let motionAmount = 0;
let expression = 0.5;
let scanStep = 0;
let scanView = null;
let nextStepTime = 0;
let fps = 0;
let lastFrameAt = 0;

const heldKeys = new Set();
let midiRoot = null;
let clockTicks = 0;
let clockInterval = 0;
let lastClockAt = 0;
const midiSent = new Map();
const lit = new Map();
const ccLast = {};

const continuous = () => state.quantize === 'off' && !(state.inputRole === 'constrain' && heldKeys.size);
// Single-voice modes (center sample, theremin) are monophonic whatever Voicing says.
const isMono = () => state.polyphony === 'mono' || !!cfg.modes[state.mode]?.monophonic;
const voiceLimit = () => (isMono() ? 1 : state.maxVoices);
const stepsActive = () => state.mode === 'scanner' || state.arpOn;
const stepDuration = () => (60 / state.bpm) * (4 / Number(state.division));

function pitchContext() {
  let quantize = state.quantize;
  let root = Number(state.root);
  let steps = cfg.scales[state.scale]?.steps ?? null;
  if (state.inputRole === 'constrain' && heldKeys.size) {
    quantize = 'scale';
    root = 0;
    steps = [...new Set([...heldKeys].map((n) => n % 12))];
  }
  if (state.inputRole === 'root' && midiRoot !== null) root = midiRoot;
  const low = state.lowNote;
  const high = Math.max(state.highNote, low + 1);
  return {
    low, high, quantize, root, steps,
    allowed: E.allowedNotes(low, high, quantize, root, steps),
    hueMapping: state.hueMapping,
    hueMappings: cfg.hueMappings,
    map: E.resolveMapping(cfg.modes[state.mode].mapping, state),
  };
}

// ---- Start, sources ---------------------------------------------------------

async function start(kind) {
  if (!audio) {
    audio = new AudioContext();
    synth = new Synth(audio, cfg.limits.synthVoices);
    applySynthParams();
  }
  await audio.resume();
  state.source = kind;
  saveSettings();
  renderControls();
  await openSource();
  $('start').classList.add('hidden');
  if (!running) {
    running = true;
    requestAnimationFrame(frame);
    setInterval(schedule, 20);
  }
  if (state.midiOn) enableMidi();
}

$('startCamera').addEventListener('click', () => start('camera'));
$('startPattern').addEventListener('click', () => start('pattern'));

function stopStream() {
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  video.srcObject = null;
}

async function openSource() {
  stopStream();
  if (state.source === 'camera') {
    try {
      const deviceId = $('cameraSelect').value;
      const size = { width: { ideal: cfg.display.width }, height: { ideal: cfg.display.height } };
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: 'user', ...size },
      });
      video.removeAttribute('src');
      video.srcObject = stream;
      await video.play();
      setStatus('camera live', 'ok');
      listCameras();
    } catch (err) {
      setStatus(`no camera (${err.name || err}); showing the test pattern`, 'warn');
      state.source = 'pattern';
      renderControls();
    }
  } else if (state.source === 'file') {
    if (!fileUrl) {
      setStatus('choose a video file', 'warn');
      return;
    }
    video.src = fileUrl;
    video.loop = true;
    await video.play().catch(() => {});
    setStatus('video file', 'ok');
  } else {
    setStatus('test pattern', 'ok');
  }
}

async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const sel = $('cameraSelect');
  const current = sel.value;
  fill(sel, [['', 'Default'], ...devices.filter((d) => d.kind === 'videoinput').map((d, i) => [d.deviceId, d.label || `Camera ${i + 1}`])]);
  sel.value = current;
}

$('cameraSelect').addEventListener('change', () => {
  if (running && state.source === 'camera') openSource();
});

$('fileInput').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(file);
  state.source = 'file';
  renderControls();
  if (running) openSource();
});

// A synthetic scene that exercises every mode: drifting colored blobs (color,
// scanner), constant movement (motion) and one white "torch" (theremin).
function drawPattern(ctx, w, h, t) {
  ctx.fillStyle = '#06060a';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 5; i++) {
    const hue = (i * 72 + t * 18) % 360;
    const x = w * (0.5 + 0.42 * Math.sin(t * 0.21 * (i + 1) + i));
    const y = h * (0.5 + 0.36 * Math.cos(t * 0.17 * (i + 1.3) + i * 2));
    const r = h * (0.16 + 0.05 * Math.sin(t * 0.7 + i));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `hsla(${hue}, 95%, ${45 + 15 * Math.sin(t * 0.4 + i)}%, 1)`);
    g.addColorStop(1, `hsla(${hue}, 95%, 40%, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  const tx = w * (0.5 + 0.44 * Math.sin(t * 0.45));
  const ty = h * (0.5 + 0.34 * Math.sin(t * 0.73));
  const g = ctx.createRadialGradient(tx, ty, 0, tx, ty, h * 0.06);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawSource(tMs) {
  const w = view.width, h = view.height;
  if (state.source === 'pattern') {
    drawPattern(vctx, w, h, tMs / 1000);
    return;
  }
  if (video.readyState < 2 || !video.videoWidth) {
    vctx.fillStyle = '#000';
    vctx.fillRect(0, 0, w, h);
    return;
  }
  const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
  const dw = video.videoWidth * scale, dh = video.videoHeight * scale;
  vctx.save();
  if (state.mirror && state.source === 'camera') {
    vctx.translate(w, 0);
    vctx.scale(-1, 1);
  }
  vctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
  vctx.restore();
}

// ---- Analysis loop ----------------------------------------------------------

function frame(t) {
  requestAnimationFrame(frame);
  if (t - lastFrameAt < 1000 / cfg.analysis.fps - 2) return;
  if (lastFrameAt) fps = fps * 0.9 + (1000 / (t - lastFrameAt)) * 0.1;
  lastFrameAt = t;

  drawSource(t);
  actx.drawImage(view, 0, 0, ana.width, ana.height);
  const img = actx.getImageData(0, 0, ana.width, ana.height);
  analyze(img, t);
  drawOverlay();
  drawKeys();
  updateReadout();
}

function analyze(img, now) {
  const gray = E.toGray(img);
  const cols = state.columns;
  const rows = state.gridRows;
  const grid = E.motionGrid(gray, prevGray, img.width, img.height, cols, rows);
  prevGray = gray;
  lastImg = img;
  lastGrid = grid;
  lastStats = E.frameStats(img);
  let sum = 0;
  for (const v of grid) sum += v;
  motionAmount = motionAmount * 0.8 + E.clamp((sum / grid.length) * 6, 0, 1) * 0.2;

  let target = lastStats.brightness;
  ccStats = lastStats;
  if (cfg.modes[state.mode].behaviour === 'hold') {
    const pitch = pitchContext();
    let cands;
    if (state.mode === 'color') {
      cands = E.colorCandidates(img, cols, state.threshold, pitch);
    } else if (state.mode === 'motion') {
      cands = E.motionCandidates(img, grid, cols, rows, state.threshold, pitch);
      target = motionAmount;
    } else if (state.mode === 'center') {
      cands = E.centerCandidate(img, state.sampleSize, state.threshold, pitch);
      const c = cands[0];
      target = c.brightness;
      ccStats = { brightness: c.brightness, saturation: c.saturation, hue: c.hue };
    } else {
      lastSpot = E.brightSpot(gray, img.width, img.height);
      cands = E.centroidCandidate(img, lastSpot, state.threshold, pitch);
      target = 1 - lastSpot.y;
    }
    lastCandidates = E.limitVoices(cands, voiceLimit());
    let desired = lastCandidates;
    // Monophonic: whichever strip wins, it is one voice, so changing strips is
    // a legato move rather than one note ending and another starting.
    if (isMono()) {
      const live = lastCandidates.find((c) => c.note !== null);
      monoSource = live ? live.slot : null;
      desired = [{ slot: 'mono', note: live ? live.note : null, velocity: live ? live.velocity : 0, strength: live ? live.strength : 0 }];
    }
    const events = tracker.update(desired, now, state.stableMs, continuous());
    if (!state.arpOn) for (const ev of events) applyHoldEvent(ev);
  }
  expression = expression * 0.85 + target * 0.15;
  if (synth) synth.setExpression(expression);
  sendCCs();
}

// ---- Output: held notes -----------------------------------------------------

function applyHoldEvent(ev) {
  if (ev.type === 'on') {
    synth?.noteOn(ev.slot, ev.note, ev.velocity);
    midiNoteOn(ev.slot, ev.note, ev.velocity);
  } else if (ev.type === 'off') {
    synth?.noteOff(ev.slot);
    midiNoteOff(ev.slot);
  } else if (ev.type === 'move') {
    const glide = continuous() ? Math.max(state.glide, 0.04) : state.glide;
    if (glide > 0 || isMono()) synth?.move(ev.slot, ev.note, Math.max(glide, 0.01));
    else synth?.noteOn(ev.slot, ev.note, ev.velocity);
    midiMove(ev.slot, ev.note, ev.velocity);
  }
}

// ---- Output: stepped notes (arpeggiator, scanner) ---------------------------

function schedule() {
  if (!audio || state.clockSource !== 'internal' || !stepsActive()) {
    nextStepTime = 0;
    return;
  }
  const now = audio.currentTime;
  if (nextStepTime < now) nextStepTime = now + 0.02;
  while (nextStepTime < now + 0.1) {
    doStep(nextStepTime);
    nextStepTime += stepDuration();
  }
}

function doStep(time) {
  const dur = stepDuration() * state.gate;
  if (state.mode === 'scanner') {
    if (!lastImg) return;
    const steps = cfg.limits.scannerSteps;
    const step = scanStep % steps;
    scanStep++;
    const cands = E.limitVoices(
      E.scannerCandidates(lastImg, step, steps, state.gridRows, state.threshold, pitchContext(), lastStats.brightness),
      voiceLimit(),
    );
    scanView = { step, steps, cands };
    for (const c of cands) if (c.note !== null) playTrigger(c.note, c.velocity, time, dur);
  } else if (state.arpOn) {
    const held = tracker.active();
    if (!held.length) return;
    const note = arp.next(held.map((h) => h.note), state.arpPattern, state.arpOctaves);
    if (note === null) return;
    playTrigger(note, Math.max(...held.map((h) => h.velocity)), time, dur);
  }
}

function playTrigger(note, velocity, time, dur) {
  synth?.trigger(note, velocity, time, dur);
  const startAt = performance.now() + (time - audio.currentTime) * 1000;
  lit.set(Math.round(note), startAt + dur * 1000);
  if (!midiReady()) return;
  const n = Math.round(note);
  const ch = state.midiChannel;
  midi.send(E.midiMessage('on', ch, n, Math.round(velocity * 127)), startAt);
  // A gate of 100% would put this off at the same instant as the next step's on.
  midi.send(E.midiMessage('off', ch, n), startAt + Math.min(dur, stepDuration() * 0.97) * 1000);
}

// ---- MIDI -------------------------------------------------------------------

const midiReady = () => state.midiOn && !!midi.output;
const bendMode = () => continuous() && isMono();

function sendBend(note, ts) {
  const offset = note - Math.round(note);
  midi.send(E.midiMessage('bend', state.midiChannel, E.pitchBendValue(offset, cfg.midi.pitchBendRangeSemitones)), ts);
}

function midiNoteOn(slot, note, velocity) {
  if (!midiReady()) return;
  const n = Math.round(note);
  if (bendMode()) sendBend(note);
  midi.send(E.midiMessage('on', state.midiChannel, n, Math.round(velocity * 127)));
  midiSent.set(slot, { note: n, ch: state.midiChannel });
}

function midiNoteOff(slot) {
  const s = midiSent.get(slot);
  if (!s) return;
  midi.send(E.midiMessage('off', s.ch, s.note));
  midiSent.delete(slot);
}

function midiMove(slot, note, velocity) {
  const s = midiSent.get(slot);
  if (!s) {
    midiNoteOn(slot, note, velocity);
    return;
  }
  const n = Math.round(note);
  if (bendMode()) sendBend(note);
  if (n !== s.note) {
    // New note before releasing the old one keeps a mono synth legato.
    midi.send(E.midiMessage('on', s.ch, n, Math.round(velocity * 127)));
    midi.send(E.midiMessage('off', s.ch, s.note));
    s.note = n;
  }
}

function releaseMidi() {
  for (const slot of [...midiSent.keys()]) midiNoteOff(slot);
  if (midi.output) midi.send(E.midiMessage('cc', state.midiChannel, 123, 0));
}

function sendCCs() {
  if (!state.sendCC || !midiReady()) return;
  const values = {
    brightness: ccStats.brightness,
    motion: motionAmount,
    saturation: ccStats.saturation,
    hue: ccStats.hue / 360,
  };
  for (const [name, cc] of Object.entries(cfg.midi.cc)) {
    const v = Math.round(E.clamp(values[name], 0, 1) * 127);
    if (ccLast[name] !== v) {
      midi.send(E.midiMessage('cc', state.midiChannel, cc, v));
      ccLast[name] = v;
    }
  }
}

function refreshMidiPorts() {
  const outSel = $('midiOut');
  const inSel = $('midiIn');
  fill(outSel, [['', 'None'], ...midi.outputs().map((o) => [o.id, o.name])]);
  fill(inSel, [['', 'None'], ...midi.inputs().map((i) => [i.id, i.name])]);
  const outs = midi.outputs();
  const outId = outs.some((o) => o.id === state.midiOutId) ? state.midiOutId : (outs[0]?.id ?? '');
  outSel.value = outId;
  midi.setOutput(outId);
  inSel.value = midi.inputs().some((i) => i.id === state.midiInId) ? state.midiInId : '';
  midi.setInput(inSel.value);
  setStatus(`MIDI: ${outs.length} out, ${midi.inputs().length} in`, outs.length ? 'ok' : 'warn');
}

async function enableMidi() {
  if (!midi.supported) {
    $('midiUnsupported').classList.remove('hidden');
    state.midiOn = false;
    saveSettings();
    renderControls();
    return;
  }
  try {
    await midi.init();
    midi.onChange = refreshMidiPorts;
    midi.onMessage = onMidiMessage;
    refreshMidiPorts();
  } catch (err) {
    setStatus(`MIDI refused (${err.name || err})`, 'warn');
    state.midiOn = false;
    saveSettings();
    renderControls();
  }
}

$('midiOut').addEventListener('change', (e) => {
  releaseMidi();
  midi.setOutput(e.target.value);
  state.midiOutId = e.target.value;
  saveSettings();
});

$('midiIn').addEventListener('change', (e) => {
  midi.setInput(e.target.value);
  state.midiInId = e.target.value;
  heldKeys.clear();
  saveSettings();
});

function onMidiMessage(data, timeStamp) {
  const [st, d1, d2] = data;
  if (st === 0xf8) {
    if (lastClockAt) clockInterval = clockInterval ? clockInterval * 0.9 + (timeStamp - lastClockAt) * 0.1 : timeStamp - lastClockAt;
    lastClockAt = timeStamp;
    if (state.clockSource === 'midi' && audio && stepsActive()) {
      const perStep = Math.max(1, Math.round((cfg.midi.clockTicksPerQuarter * 4) / Number(state.division)));
      if (clockTicks % perStep === 0) doStep(audio.currentTime + 0.005);
      clockTicks++;
    }
    return;
  }
  if (st === 0xfa) {
    clockTicks = 0;
    scanStep = 0;
    arp.reset();
    return;
  }
  const type = st & 0xf0;
  if (type === 0x90 && d2 > 0) {
    heldKeys.add(d1);
    midiRoot = d1 % 12;
  } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
    heldKeys.delete(d1);
  }
}

// ---- Synth parameters, panic ------------------------------------------------

function applySynthParams() {
  if (!synth) return;
  synth.setParams({
    enabled: state.synthOn, waveform: state.waveform, attack: state.attack, release: state.release,
    cutoff: state.cutoff, resonance: state.resonance, filterMod: state.filterMod, glide: state.glide,
    delayMix: state.delayMix, volume: state.volume,
  });
  synth.setTempo(state.bpm);
}

function panic() {
  for (const ev of tracker.clear()) applyHoldEvent(ev);
  synth?.allOff();
  releaseMidi();
  lit.clear();
  arp.reset();
  scanView = null;
}

$('panic').addEventListener('click', panic);

// ---- Drawing ----------------------------------------------------------------

const pcHue = (pc) => {
  const idx = cfg.hueMappings.scriabin.pitchClasses.indexOf(((pc % 12) + 12) % 12);
  return idx * 30;
};

function soundingSlots() {
  const out = new Set();
  for (const a of tracker.active()) {
    if (a.slot === 'mono') { if (monoSource) out.add(monoSource); } else out.add(a.slot);
  }
  return out;
}

function label(ctx, text, x, y, color) {
  ctx.font = '600 15px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,0.75)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function drawOverlay() {
  const w = overlay.width, h = overlay.height;
  octx.clearRect(0, 0, w, h);
  const names = cfg.noteNames;
  const sounding = soundingSlots();

  if (state.mode === 'color') {
    const n = lastCandidates.length;
    lastCandidates.forEach((c, i) => {
      const x0 = (i * w) / n, cw = w / n;
      const on = sounding.has(c.slot);
      octx.strokeStyle = c.note !== null ? `hsla(${c.hue}, 90%, 60%, ${on ? 1 : 0.5})` : 'rgba(255,255,255,0.12)';
      octx.lineWidth = on ? 3 : 1;
      octx.strokeRect(x0 + 2, 2, cw - 4, h - 4);
      if (on) {
        octx.fillStyle = `hsla(${c.hue}, 90%, 60%, 0.12)`;
        octx.fillRect(x0 + 2, 2, cw - 4, h - 4);
      }
      if (c.note !== null) label(octx, E.noteName(c.note, names), x0 + cw / 2, h - 14, on ? '#fff' : '#aaa');
    });
  } else if (state.mode === 'motion' && lastGrid) {
    const cols = state.columns, rows = state.gridRows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const m = E.clamp(lastGrid[r * cols + c] * 3, 0, 1);
        if (m < 0.03) continue;
        octx.fillStyle = `rgba(255, 95, 162, ${m * 0.6})`;
        octx.fillRect((c * w) / cols, (r * h) / rows, w / cols, h / rows);
      }
    }
    lastCandidates.forEach((c, i) => {
      const x = ((i + 0.5) * w) / cols;
      const on = sounding.has(c.slot);
      octx.strokeStyle = on ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.08)';
      octx.lineWidth = on ? 2 : 1;
      octx.strokeRect((i * w) / cols + 1, 1, w / cols - 2, h - 2);
      if (on && c.note !== null) label(octx, E.noteName(c.note, names), x, h - 14, '#fff');
    });
  } else if (state.mode === 'center' && lastCandidates[0]?.region) {
    drawCenterSample(lastCandidates[0], sounding.size > 0);
  } else if (state.mode === 'centroid' && lastSpot) {
    const c = lastCandidates[0];
    const on = sounding.size > 0;
    const x = lastSpot.x * w, y = lastSpot.y * h;
    octx.strokeStyle = on ? '#fff' : 'rgba(255,255,255,0.35)';
    octx.lineWidth = 2;
    octx.beginPath();
    octx.arc(x, y, 18 + 30 * (c?.strength ?? 0), 0, Math.PI * 2);
    octx.moveTo(x - 40, y); octx.lineTo(x + 40, y);
    octx.moveTo(x, y - 40); octx.lineTo(x, y + 40);
    octx.stroke();
    if (c && c.note !== null) {
      const cents = Math.round((c.note - Math.round(c.note)) * 100);
      const txt = E.noteName(c.note, names) + (state.quantize === 'off' ? ` ${cents >= 0 ? '+' : ''}${cents}c` : '');
      label(octx, txt, x, y - 48, on ? '#fff' : '#aaa');
    }
  } else if (state.mode === 'scanner' && scanView) {
    const { step, steps, cands } = scanView;
    const x0 = (step * w) / steps, cw = w / steps;
    octx.fillStyle = 'rgba(255,255,255,0.10)';
    octx.fillRect(x0, 0, cw, h);
    octx.strokeStyle = 'rgba(255,255,255,0.6)';
    octx.lineWidth = 1;
    octx.strokeRect(x0 + 0.5, 0.5, cw - 1, h - 1);
    for (const c of cands) {
      if (c.note === null) continue;
      const y = c.y * h;
      octx.fillStyle = `hsla(${pcHue(Math.round(c.note))}, 90%, 62%, 0.9)`;
      octx.beginPath();
      octx.arc(x0 + cw / 2, y, 6 + 8 * c.strength, 0, Math.PI * 2);
      octx.fill();
      label(octx, E.noteName(c.note, names), x0 + cw / 2 + (step > steps / 2 ? -38 : 38), y + 5, '#fff');
    }
  }
}

// The sample rectangle, a swatch of its average color, and its HSB and note.
function drawCenterSample(c, on) {
  const w = overlay.width, h = overlay.height;
  const sx = w / ana.width, sy = h / ana.height;
  const { x0, y0, x1, y1 } = c.region;
  const rx = x0 * sx, ry = y0 * sy, rw = (x1 - x0) * sx, rh = (y1 - y0) * sy;
  octx.lineWidth = on ? 3 : 2;
  octx.strokeStyle = 'rgba(0,0,0,0.6)';
  octx.strokeRect(rx - 1, ry - 1, rw + 2, rh + 2);
  octx.strokeStyle = on ? '#fff' : 'rgba(255,255,255,0.55)';
  octx.strokeRect(rx, ry, rw, rh);
  const [r, g, b] = c.rgb.map(Math.round);
  const sw = 56, swx = 16, swy = h - sw - 16;
  octx.fillStyle = `rgb(${r}, ${g}, ${b})`;
  octx.fillRect(swx, swy, sw, sw);
  octx.strokeStyle = '#fff';
  octx.lineWidth = 2;
  octx.strokeRect(swx, swy, sw, sw);
  octx.textAlign = 'left';
  octx.font = '600 14px ui-monospace, monospace';
  const lines = [
    `H ${Math.round(c.hue)}°  S ${Math.round(c.saturation * 100)}%  B ${Math.round(c.brightness * 100)}%`,
    c.note !== null ? E.noteName(c.note, cfg.noteNames) : 'silent (grey)',
  ];
  lines.forEach((t, i) => {
    const y = swy + 22 + i * 22;
    octx.lineWidth = 4;
    octx.strokeStyle = 'rgba(0,0,0,0.75)';
    octx.strokeText(t, swx + sw + 12, y);
    octx.fillStyle = i === 1 && on ? '#fff' : '#ccc';
    octx.fillText(t, swx + sw + 12, y);
  });
}

function currentNotes() {
  const now = performance.now();
  const notes = new Set();
  if (!state.arpOn && state.mode !== 'scanner') for (const a of tracker.active()) notes.add(Math.round(a.note));
  for (const [n, until] of lit) {
    if (until < now) lit.delete(n);
    else notes.add(n);
  }
  return notes;
}

const isBlack = (n) => [1, 3, 6, 8, 10].includes(((n % 12) + 12) % 12);

function drawKeys() {
  const dpr = window.devicePixelRatio || 1;
  const cssW = keysCanvas.clientWidth, cssH = keysCanvas.clientHeight;
  if (keysCanvas.width !== Math.round(cssW * dpr)) {
    keysCanvas.width = Math.round(cssW * dpr);
    keysCanvas.height = Math.round(cssH * dpr);
  }
  const w = keysCanvas.width, h = keysCanvas.height;
  kctx.clearRect(0, 0, w, h);
  const low = state.lowNote, high = state.highNote;
  const notes = currentNotes();
  const held = state.arpOn ? new Set(tracker.active().map((a) => Math.round(a.note))) : new Set();
  const allowed = pitchContext().allowed;
  const inScale = allowed ? new Set(allowed) : null;
  const whites = [];
  for (let n = low; n <= high; n++) if (!isBlack(n)) whites.push(n);
  const kw = w / Math.max(1, whites.length);
  const xOf = new Map();
  whites.forEach((n, i) => xOf.set(n, i * kw));
  const fillFor = (n, base) => (notes.has(n) ? `hsl(${pcHue(n)}, 90%, 60%)` : held.has(n) ? `hsl(${pcHue(n)}, 50%, 35%)` : base);
  for (const n of whites) {
    kctx.fillStyle = fillFor(n, inScale && !inScale.has(n) ? '#8d8c98' : '#e8e7f0');
    kctx.fillRect(xOf.get(n) + 1, 0, kw - 2, h);
  }
  for (let n = low; n <= high; n++) {
    if (!isBlack(n)) continue;
    const left = xOf.get(n - 1);
    if (left === undefined) continue;
    kctx.fillStyle = fillFor(n, inScale && !inScale.has(n) ? '#0b0b10' : '#2a2934');
    kctx.fillRect(left + kw * 0.65, 0, kw * 0.7, h * 0.6);
  }
}

function updateReadout() {
  const notes = [...currentNotes()].sort((a, b) => a - b);
  $('notes').textContent = notes.length ? notes.map((n) => E.noteName(n, cfg.noteNames)).join('  ') : '·';
  const parts = [
    `light ${Math.round(lastStats.brightness * 100)}%`,
    `color ${Math.round(lastStats.saturation * 100)}%`,
    `motion ${Math.round(motionAmount * 100)}%`,
    `${Math.round(fps)} fps`,
  ];
  if (state.clockSource === 'midi') parts.push(clockInterval ? `clock ${Math.round(60000 / (clockInterval * cfg.midi.clockTicksPerQuarter))} bpm` : 'waiting for clock');
  $('meters').textContent = parts.join(' · ');
}

// ---- Boot -------------------------------------------------------------------

if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  $('startCamera').disabled = true;
  $('startCamera').textContent = 'Camera needs HTTPS';
}
if (!('requestMIDIAccess' in navigator)) $('midiUnsupported').classList.remove('hidden');
renderControls();
