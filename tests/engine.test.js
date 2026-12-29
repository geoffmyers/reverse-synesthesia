import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../engine.js';

const cfg = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));

function solid(width, height, rgb) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
  }
  return { data, width, height };
}

function paint(img, x0, y0, x1, y1, rgb) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * img.width + x) * 4;
    img.data[i] = rgb[0]; img.data[i + 1] = rgb[1]; img.data[i + 2] = rgb[2];
  }
}

// A pitch context with the given mode's own routing unless `over.map` says otherwise.
const pitch = (over = {}, mode = 'color') => {
  const p = {
    low: 48, high: 84, quantize: 'scale', root: 0, steps: cfg.scales.major.steps,
    hueMapping: 'scriabin', hueMappings: cfg.hueMappings,
    map: E.resolveMapping(cfg.modes[mode].mapping, {}), ...over,
  };
  p.allowed = E.allowedNotes(p.low, p.high, p.quantize, p.root, p.steps);
  return p;
};

test('rgbToHsv covers the primaries', () => {
  assert.deepEqual(E.rgbToHsv(255, 0, 0), { h: 0, s: 1, v: 1 });
  assert.equal(E.rgbToHsv(0, 255, 0).h, 120);
  assert.equal(E.rgbToHsv(0, 0, 255).h, 240);
  assert.equal(E.rgbToHsv(128, 128, 128).s, 0);
});

test('regionStats averages hue across the red seam instead of landing on cyan', () => {
  const img = solid(4, 1, [255, 0, 0]);
  paint(img, 0, 0, 2, 1, [255, 0, 30]); // ~353 deg
  paint(img, 2, 0, 4, 1, [255, 30, 0]); // ~7 deg
  const st = E.regionStats(img, 0, 0, 4, 1);
  assert.ok(st.hue < 10 || st.hue > 350, `hue ${st.hue}`);
});

test('Scriabin mapping walks the circle of fifths', () => {
  const pc = (h) => E.hueToPitchClass(h, 'scriabin', cfg.hueMappings);
  assert.equal(pc(0), 0);   // red C
  assert.equal(pc(30), 7);  // orange G
  assert.equal(pc(60), 2);  // yellow D
  assert.equal(pc(359), 0); // wraps back to C
  assert.equal(E.hueToPitchClass(45, 'spectrum', cfg.hueMappings), 1.5);
});

test('quantize snaps to the nearest scale tone and leaves continuous pitch alone', () => {
  const major = cfg.scales.major.steps;
  assert.equal(E.quantize(61, 'scale', 0, major), 60); // C# -> C (tie goes low)
  assert.equal(E.quantize(61.6, 'scale', 0, major), 62);
  assert.equal(E.quantize(66, 'scale', 7, major), 66); // F# is in G major
  assert.equal(E.quantize(60.4, 'chromatic', 0, major), 60);
  assert.equal(E.quantize(60.4, 'off', 0, major), 60.4);
});

test('allowedNotes lists a scale across the range, null when continuous', () => {
  assert.deepEqual(E.allowedNotes(60, 72, 'scale', 0, cfg.scales.major_pentatonic.steps), [60, 62, 64, 67, 69, 72]);
  assert.equal(E.allowedNotes(60, 72, 'chromatic', 0, null).length, 13);
  assert.equal(E.allowedNotes(60, 72, 'off', 0, null), null);
});

test('positionToNote gives evenly spaced positions distinct scale degrees', () => {
  const allowed = [60, 62, 64, 67, 69];
  const notes = [0.1, 0.3, 0.5, 0.7, 0.9].map((x) => E.positionToNote(x, 60, 72, allowed));
  assert.deepEqual(notes, allowed);
  assert.equal(E.positionToNote(1, 60, 72, allowed), 69);
  assert.equal(E.positionToNote(0.5, 60, 72, null), 66);
});

test('colorCandidates: grey strips are silent, a vivid red strip plays a C in range', () => {
  const img = solid(30, 10, [120, 120, 120]);
  paint(img, 10, 0, 20, 10, [230, 10, 10]);
  const cands = E.colorCandidates(img, 3, 0.18, pitch());
  assert.equal(cands.length, 3);
  assert.equal(cands[0].note, null);
  assert.equal(cands[2].note, null);
  const n = cands[1].note;
  assert.ok(n >= 48 && n <= 84, `note ${n}`);
  assert.equal(((n % 12) + 12) % 12, 0);
});

test('colorCandidates: brightness raises the octave', () => {
  const dark = solid(10, 10, [90, 0, 0]);
  const bright = solid(10, 10, [255, 0, 0]);
  const p = pitch({ quantize: 'chromatic' });
  const lo = E.colorCandidates(dark, 1, 0.1, p)[0].note;
  const hi = E.colorCandidates(bright, 1, 0.1, p)[0].note;
  assert.ok(hi > lo, `${lo} -> ${hi}`);
});

test('centerRegion is centered and scales with size, up to the whole frame', () => {
  assert.deepEqual(E.centerRegion(64, 48, 0.25), { x0: 24, y0: 18, x1: 40, y1: 30 });
  assert.deepEqual(E.centerRegion(64, 48, 1), { x0: 0, y0: 0, x1: 64, y1: 48 });
  const tiny = E.centerRegion(64, 48, 0);
  assert.equal(tiny.x1 - tiny.x0, 1);
  assert.equal(tiny.y1 - tiny.y0, 1);
});

test('meanColor is the plain RGB average, converted to HSB', () => {
  const img = solid(2, 1, [255, 0, 0]);
  paint(img, 1, 0, 2, 1, [0, 0, 255]);
  const c = E.meanColor(img, 0, 0, 2, 1);
  assert.deepEqual([c.r, c.g, c.b], [127.5, 0, 127.5]);
  assert.equal(c.h, 300); // red + blue average to magenta
  assert.equal(c.s, 1);
  assert.equal(c.v, 0.5);
});

test('centerCandidate: one voice from the middle patch, sized by the slider', () => {
  const img = solid(64, 48, [128, 128, 128]);
  paint(img, 28, 20, 36, 28, [240, 10, 10]); // red square at the center
  const small = E.centerCandidate(img, 0.1, 0.18, pitch({}, 'center'));
  assert.equal(small.length, 1);
  assert.equal(small[0].slot, 'center');
  assert.equal(((small[0].note % 12) + 12) % 12, 0); // red -> C (Scriabin)
  assert.ok(small[0].note >= 48 && small[0].note <= 84);
  // Grow the sample to the whole frame and the grey surround dilutes the red
  // below the threshold: silent.
  const whole = E.centerCandidate(img, 1, 0.18, pitch({}, 'center'));
  assert.equal(whole[0].note, null);
  assert.ok(whole[0].saturation < small[0].saturation);
});

test('centerCandidate: brightness raises the octave, saturation the velocity', () => {
  const p = pitch({ quantize: 'chromatic' }, 'center');
  const dark = E.centerCandidate(solid(16, 16, [90, 0, 0]), 0.5, 0.1, p)[0];
  const bright = E.centerCandidate(solid(16, 16, [255, 0, 0]), 0.5, 0.1, p)[0];
  assert.ok(bright.note > dark.note, `${dark.note} -> ${bright.note}`);
  const pale = E.centerCandidate(solid(16, 16, [255, 150, 150]), 0.5, 0.1, p)[0];
  assert.ok(pale.velocity < bright.velocity);
});

test('resolveMapping: auto keeps the mode routing, a setting overrides one target', () => {
  const mode = cfg.modes.color.mapping;
  assert.deepEqual(E.resolveMapping(mode, { mapPitch: 'auto', mapOctave: 'auto', mapVelocity: 'auto' }), mode);
  assert.deepEqual(E.resolveMapping(mode, { mapPitch: 'brightness', mapVelocity: 'fixed' }),
    { pitch: 'brightness', octave: mode.octave, velocity: 'fixed' });
});

test('voiceNote: H, S and B can each drive pitch, octave or velocity', () => {
  const base = { hue: 0, saturation: 0.5, brightness: 0.5, position: 0.5, height: 0.5, strength: 0.5 };
  const ctx = (map) => pitch({ quantize: 'chromatic', map });
  // Brightness as pitch across the whole range: darker is lower.
  const byB = ctx({ pitch: 'brightness', octave: 'none', velocity: 'saturation' });
  assert.equal(E.voiceNote({ ...base, brightness: 0 }, byB), 48);
  assert.equal(E.voiceNote({ ...base, brightness: 1 }, byB), 84);
  // Saturation as octave, hue as pitch class: same class, different octaves.
  const hs = ctx({ pitch: 'hue', octave: 'saturation', velocity: 'brightness' });
  const lo = E.voiceNote({ ...base, saturation: 0 }, hs);
  const hi = E.voiceNote({ ...base, saturation: 1 }, hs);
  assert.equal(lo % 12, 0);
  assert.equal(hi % 12, 0);
  assert.ok(hi - lo >= 24, `${lo} -> ${hi}`);
  // Hue with no octave source sits in the middle of the range.
  const mid = E.voiceNote(base, ctx({ pitch: 'hue', octave: 'none', velocity: 'fixed' }));
  assert.ok(mid >= 60 && mid < 72, `${mid}`);
  // Pitch within one octave when brightness picks the octave.
  const within = ctx({ pitch: 'saturation', octave: 'brightness', velocity: 'fixed' });
  assert.equal(E.voiceNote({ ...base, saturation: 0.5, brightness: 0 }, within), 54);
  // Velocity from any source, or fixed.
  assert.equal(E.voiceVelocity({ ...base, hue: 360 }, { velocity: 'hue' }), 1);
  assert.equal(E.voiceVelocity({ ...base, brightness: 0 }, { velocity: 'brightness' }), 0.25);
  assert.equal(E.voiceVelocity(base, { velocity: 'fixed' }), 0.8);
});

test('every mode honours the routing: motion keys can play the color of what moves', () => {
  const w = 40, h = 10;
  const prev = E.toGray(solid(w, h, [0, 0, 0]));
  const curImg = solid(w, h, [0, 0, 0]);
  paint(curImg, 0, 0, 10, 10, [255, 255, 0]); // a yellow hand at the far left (low position)
  const grid = E.motionGrid(E.toGray(curImg), prev, w, h, 4, 2);
  const byHue = pitch({ map: { pitch: 'hue', octave: 'none', velocity: 'saturation' } }, 'motion');
  const note = E.motionCandidates(curImg, grid, 4, 2, 0.18, byHue)[0].note;
  assert.equal(note % 12, 2); // yellow -> D (Scriabin), not the column's low key
});

test('motionCandidates plays the column that moved', () => {
  const w = 40, h = 10;
  const prev = E.toGray(solid(w, h, [0, 0, 0]));
  const curImg = solid(w, h, [0, 0, 0]);
  paint(curImg, 30, 0, 40, 10, [255, 255, 255]);
  const cur = E.toGray(curImg);
  const grid = E.motionGrid(cur, prev, w, h, 4, 2);
  const cands = E.motionCandidates(curImg, grid, 4, 2, 0.18, pitch({}, 'motion'));
  assert.deepEqual(cands.map((c) => c.note !== null), [false, false, false, true]);
  assert.ok(cands[3].note > 70);
});

test('brightSpot finds a torch in a dark room', () => {
  const img = solid(40, 30, [20, 20, 20]);
  paint(img, 30, 5, 34, 9, [255, 255, 255]);
  const g = E.toGray(img);
  const spot = E.brightSpot(g, 40, 30);
  assert.ok(Math.abs(spot.x - 0.8) < 0.03, `x ${spot.x}`);
  assert.ok(Math.abs(spot.y - 0.233) < 0.03, `y ${spot.y}`);
  assert.ok(spot.contrast > 0.8);
  assert.notEqual(E.centroidCandidate(img, spot, 0.2, pitch({}, 'centroid'))[0].note, null);
  const grey = solid(10, 10, [128, 128, 128]);
  const flat = E.brightSpot(E.toGray(grey), 10, 10);
  assert.equal(E.centroidCandidate(grey, flat, 0.2, pitch({}, 'centroid'))[0].note, null);
});

test('scannerCandidates: top of the frame is high, bottom low', () => {
  const img = solid(16, 16, [0, 0, 0]);
  paint(img, 0, 0, 1, 2, [255, 0, 0]);
  paint(img, 0, 14, 1, 16, [0, 0, 255]);
  const cands = E.scannerCandidates(img, 0, 16, 8, 0.2, pitch({}, 'scanner'), 0.05);
  const live = cands.filter((c) => c.note !== null);
  assert.equal(live.length, 2);
  assert.ok(live[0].note > live[1].note);
});

test('limitVoices keeps the strongest and never doubles a key', () => {
  const cands = [
    { slot: 'a', note: 60, strength: 0.2 },
    { slot: 'b', note: 64, strength: 0.9 },
    { slot: 'c', note: 64, strength: 0.5 },
    { slot: 'd', note: 67, strength: 0.7 },
  ];
  const out = E.limitVoices(cands, 2);
  assert.deepEqual(out.map((c) => c.note), [null, 64, null, 67]);
});

test('SlotTracker debounces note changes and releases', () => {
  const t = new E.SlotTracker();
  assert.deepEqual(t.update([{ slot: 'a', note: 60, velocity: 1 }], 0, 100), []);
  assert.deepEqual(t.update([{ slot: 'a', note: 60, velocity: 1 }], 50, 100), []);
  assert.deepEqual(t.update([{ slot: 'a', note: 60, velocity: 1 }], 100, 100).map((e) => e.type), ['on']);
  // A one-frame flicker to another note never sounds.
  assert.deepEqual(t.update([{ slot: 'a', note: 62, velocity: 1 }], 120, 100), []);
  assert.deepEqual(t.update([{ slot: 'a', note: 60, velocity: 1 }], 140, 100), []);
  // A held change becomes a move.
  t.update([{ slot: 'a', note: 62, velocity: 1 }], 200, 100);
  assert.deepEqual(t.update([{ slot: 'a', note: 62, velocity: 1 }], 300, 100).map((e) => e.type), ['move']);
  // A slot that disappears from the list is released too.
  t.update([], 400, 100);
  assert.deepEqual(t.update([], 500, 100).map((e) => e.type), ['off']);
  assert.deepEqual(t.active(), []);
});

test('SlotTracker with stableMs 0 is immediate, and continuous slots glide every frame', () => {
  const t = new E.SlotTracker();
  assert.equal(t.update([{ slot: 'a', note: 60.2 }], 0, 0, true)[0].type, 'on');
  const ev = t.update([{ slot: 'a', note: 60.7 }], 10, 500, true);
  assert.deepEqual(ev.map((e) => [e.type, e.note]), [['move', 60.7]]);
  assert.deepEqual(t.clear().map((e) => e.type), ['off']);
});

test('SlotTracker starts a continuously moving note after stableMs (the theremin bug)', () => {
  const t = new E.SlotTracker();
  const types = [];
  for (let i = 0; i <= 10; i++) {
    for (const e of t.update([{ slot: 'a', note: 60 + i * 0.3 }], i * 30, 120, true)) types.push(e.type);
  }
  assert.equal(types[0], 'on');
  assert.ok(types.slice(1).every((x) => x === 'move'));
});

test('arpSequence patterns', () => {
  assert.deepEqual(E.arpSequence([64, 60, 67], 'up', 1), [60, 64, 67]);
  assert.deepEqual(E.arpSequence([64, 60, 67], 'down', 1), [67, 64, 60]);
  assert.deepEqual(E.arpSequence([64, 60, 67], 'updown', 1), [60, 64, 67, 64]);
  assert.deepEqual(E.arpSequence([64, 60], 'order', 2), [64, 60, 76, 72]);
  assert.deepEqual(E.arpSequence([], 'up', 2), []);
});

test('Arpeggiator steps through and survives the held set shrinking', () => {
  const a = new E.Arpeggiator(() => 0);
  assert.deepEqual([1, 2, 3, 4].map(() => a.next([60, 64, 67], 'up', 1)), [60, 64, 67, 60]);
  assert.equal(a.next([60], 'up', 1), 60);
  assert.equal(a.next([], 'up', 1), null);
  assert.equal(a.next([60, 64], 'random', 1), 60);
});

test('MIDI encoding', () => {
  assert.deepEqual(E.midiMessage('on', 1, 60, 100), [0x90, 60, 100]);
  assert.deepEqual(E.midiMessage('off', 16, 60), [0x8f, 60, 0]);
  assert.deepEqual(E.midiMessage('cc', 2, 74, 200), [0xb1, 74, 127]);
  assert.deepEqual(E.midiMessage('bend', 1, 8192), [0xe0, 0, 64]);
  assert.equal(E.pitchBendValue(0, 2), 8192);
  assert.equal(E.pitchBendValue(2, 2), 16383);
  assert.equal(E.pitchBendValue(-0.5, 2), 6144);
});

test('every default refers to something config defines', () => {
  const d = cfg.defaults;
  assert.ok(cfg.modes[d.mode]);
  assert.ok(cfg.scales[d.scale]);
  assert.ok(cfg.hueMappings[d.hueMapping]);
  assert.ok(cfg.quantizeModes[d.quantize]);
  assert.ok(cfg.arpPatterns[d.arpPattern]);
  assert.ok(cfg.divisions[String(d.division)]);
  assert.ok(cfg.waveforms[d.waveform]);
  assert.ok(cfg.inputRoles[d.inputRole]);
  for (const s of Object.values(cfg.scales)) assert.ok(s.steps.every((x) => x >= 0 && x < 12));
  assert.equal(cfg.hueMappings.scriabin.pitchClasses.length, 12);
  assert.equal(new Set(cfg.hueMappings.scriabin.pitchClasses).size, 12);
  for (const [name, m] of Object.entries(cfg.modes)) {
    for (const target of ['pitch', 'octave', 'velocity']) {
      assert.ok(cfg.mapTargets[target].includes(m.mapping[target]), `${name}.${target}`);
    }
  }
  for (const list of Object.values(cfg.mapTargets)) for (const src of list) assert.ok(cfg.mapSources[src], src);
});
