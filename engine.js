// Reverse Synesthesia engine: pixels in, notes out.
//
// Pure functions and small classes with no DOM, Web Audio or Web MIDI, so the
// whole mapping from a frame to note events runs under `node --test`. An image
// here is anything shaped like ImageData: { data: Uint8ClampedArray (RGBA),
// width, height }. Notes are MIDI note numbers, fractional when quantization
// is off.

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

// Statistics of a rectangle (pixel bounds, end-exclusive). Hue is the circular
// mean weighted by vividness (saturation x value), so a red and a grey pixel
// average to red rather than to a muddy pink, and red/violet do not average to
// green across the 0/360 seam.
export function regionStats(img, x0, y0, x1, y1) {
  const { data, width } = img;
  let n = 0, sumV = 0, sumS = 0, sumVivid = 0, hx = 0, hy = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const { h, s, v } = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      const w = s * v;
      const rad = (h * Math.PI) / 180;
      hx += Math.cos(rad) * w;
      hy += Math.sin(rad) * w;
      sumV += v; sumS += s; sumVivid += w;
      n++;
    }
  }
  if (n === 0) return { hue: 0, saturation: 0, brightness: 0, vivid: 0, coherence: 0 };
  let hue = (Math.atan2(hy, hx) * 180) / Math.PI;
  if (hue < 0) hue += 360;
  return {
    hue,
    saturation: sumS / n,
    brightness: sumV / n,
    vivid: sumVivid / n,
    coherence: sumVivid > 0 ? Math.hypot(hx, hy) / sumVivid : 0,
  };
}

export function frameStats(img) {
  return regionStats(img, 0, 0, img.width, img.height);
}

export function toGray(img) {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let p = 0, i = 0; p < out.length; p++, i += 4) {
    out[p] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
  }
  return out;
}

// Mean absolute frame difference per grid cell, 0..1.
export function motionGrid(gray, prevGray, width, height, cols, rows) {
  const grid = new Float32Array(cols * rows);
  if (!prevGray || prevGray.length !== gray.length) return grid;
  const counts = new Uint16Array(cols * rows);
  for (let y = 0; y < height; y++) {
    const r = Math.min(rows - 1, Math.floor((y * rows) / height));
    for (let x = 0; x < width; x++) {
      const c = Math.min(cols - 1, Math.floor((x * cols) / width));
      const p = y * width + x;
      grid[r * cols + c] += Math.abs(gray[p] - prevGray[p]);
      counts[r * cols + c]++;
    }
  }
  for (let k = 0; k < grid.length; k++) grid[k] = counts[k] ? grid[k] / counts[k] : 0;
  return grid;
}

// Centroid of the pixels within a whisker of the brightest one. `contrast` is
// how far that spot stands above the frame's mean, which is what gates it:
// a dim room with a phone torch has high contrast, a flat grey wall none.
export function brightSpot(gray, width, height) {
  let max = 0, sum = 0;
  for (let p = 0; p < gray.length; p++) {
    sum += gray[p];
    if (gray[p] > max) max = gray[p];
  }
  const mean = gray.length ? sum / gray.length : 0;
  const floor = max - 0.06;
  let wx = 0, wy = 0, w = 0, area = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const g = gray[y * width + x];
      if (g >= floor) {
        const k = g - floor + 0.001;
        wx += (x + 0.5) * k; wy += (y + 0.5) * k; w += k; area++;
      }
    }
  }
  if (w === 0) return { x: 0.5, y: 0.5, contrast: 0, area: 0 };
  return { x: wx / w / width, y: wy / w / height, contrast: max - mean, area: area / gray.length };
}

// ---- Pitch ----------------------------------------------------------------

export function hueToPitchClass(hue, mappingKey, hueMappings) {
  const h = ((hue % 360) + 360) % 360;
  const mapping = hueMappings[mappingKey];
  if (mapping && mapping.pitchClasses) {
    return mapping.pitchClasses[Math.round(h / 30) % 12];
  }
  return (h / 30) % 12;
}

const inScale = (n, root, set) => set.has((((Math.round(n) - root) % 12) + 12) % 12);

export function quantize(note, mode, root, steps) {
  if (mode === 'off') return note;
  if (mode === 'chromatic' || !steps || steps.length === 0) return Math.round(note);
  const set = new Set(steps);
  let best = Math.round(note), bestDist = Infinity;
  for (let n = Math.floor(note) - 12; n <= Math.ceil(note) + 12; n++) {
    const d = Math.abs(n - note);
    if (inScale(n, root, set) && d < bestDist) { best = n; bestDist = d; }
  }
  return best;
}

// Every playable note in [low, high], or null when pitch is continuous.
export function allowedNotes(low, high, mode, root, steps) {
  if (mode === 'off') return null;
  const out = [];
  const set = mode === 'scale' && steps && steps.length ? new Set(steps) : null;
  for (let n = Math.ceil(low); n <= Math.floor(high); n++) {
    if (!set || inScale(n, root, set)) out.push(n);
  }
  return out.length ? out : null;
}

// A position 0..1 across the pitch range. With a scale, each slice of the range
// is one scale degree, so evenly spaced columns become distinct keys instead of
// several columns snapping to the same note.
export function positionToNote(pos, low, high, allowed) {
  const x = clamp(pos, 0, 1);
  if (allowed) return allowed[Math.min(allowed.length - 1, Math.floor(x * allowed.length))];
  return low + x * (high - low);
}

export function midiToFreq(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export function noteName(note, names) {
  const n = Math.round(note);
  return names[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
}

// ---- Vision -> candidate notes ----------------------------------------------
//
// Each mode returns one candidate per slot, { slot, note|null, velocity, strength,
// x, y }, and every slot is listed on every frame (note null when silent) so the
// tracker can release it.
//
// Every voice is described by the same features, measured over its own patch of
// the image: hue (degrees), saturation, brightness, position (the mode's pitch
// axis: across the frame, or up it for the scanner), height (1 at the top) and
// strength (the mode's own intensity: vividness, motion, contrast). Which
// features become pitch, octave and velocity is `pitch.map`, so every mode can
// be re-routed; each mode's own routing is its `mapping` in config.json.
//
// `pitch` = { low, high, quantize, root, steps, allowed, hueMapping, hueMappings,
// map: { pitch, octave, velocity } }.

const unit = (features, source) => clamp(source === 'hue' ? features.hue / 360 : features[source], 0, 1);

// The mode's own routing wherever a setting says 'auto'.
export function resolveMapping(modeMapping, settings) {
  return {
    pitch: settings.mapPitch && settings.mapPitch !== 'auto' ? settings.mapPitch : modeMapping.pitch,
    octave: settings.mapOctave && settings.mapOctave !== 'auto' ? settings.mapOctave : modeMapping.octave,
    velocity: settings.mapVelocity && settings.mapVelocity !== 'auto' ? settings.mapVelocity : modeMapping.velocity,
  };
}

// Pitch: hue always picks a pitch class (through the hue mapping); any other
// source is a position, across the whole range when octave is 'none', or within
// one octave when something else picks the octave. Octave: a 0..1 source picks
// one of the octaves the range spans; 'none' with hue means the octave holding
// the range's midpoint.
export function voiceNote(features, pitch) {
  const { map } = pitch;
  const octLow = Math.floor(pitch.low / 12);
  const octHigh = Math.max(octLow, Math.floor(pitch.high / 12));
  const octave = map.octave === 'none' ? null : octLow + Math.round(unit(features, map.octave) * (octHigh - octLow));
  let note;
  if (map.pitch === 'hue') {
    const pc = hueToPitchClass(features.hue, pitch.hueMapping, pitch.hueMappings);
    note = (octave ?? Math.floor((pitch.low + pitch.high) / 24)) * 12 + pc;
  } else {
    const p = unit(features, map.pitch);
    if (octave === null) return positionToNote(p, pitch.low, pitch.high, pitch.allowed);
    note = octave * 12 + Math.min(p, 0.9999) * 12;
  }
  while (note < pitch.low) note += 12;
  while (note > pitch.high) note -= 12;
  return quantize(note, pitch.quantize, pitch.root, pitch.steps);
}

export function voiceVelocity(features, map) {
  if (map.velocity === 'fixed') return 0.8;
  return 0.25 + 0.75 * unit(features, map.velocity);
}

// A gated voice: silent unless the mode's own strength clears the threshold.
function voice(slot, features, gate, pitch, extra) {
  return {
    slot,
    note: gate ? voiceNote(features, pitch) : null,
    velocity: voiceVelocity(features, pitch.map),
    strength: features.strength,
    hue: features.hue, saturation: features.saturation, brightness: features.brightness,
    ...extra,
  };
}

const colorFeatures = (st) => ({ hue: st.hue, saturation: st.saturation, brightness: st.brightness });

export function colorCandidates(img, columns, threshold, pitch) {
  const out = [];
  for (let c = 0; c < columns; c++) {
    const x0 = Math.floor((c * img.width) / columns);
    const x1 = Math.floor(((c + 1) * img.width) / columns);
    const st = regionStats(img, x0, 0, x1, img.height);
    const x = (c + 0.5) / columns;
    const f = { ...colorFeatures(st), position: x, height: 0.5, strength: clamp(st.vivid * 2, 0, 1) };
    out.push(voice(`c${c}`, f, st.vivid >= threshold * 0.5, pitch, { x, y: 0.5 }));
  }
  return out;
}

// The rectangle at the middle of the frame covering `size` (0..1) of its width
// and height; at 1 it is the whole frame.
export function centerRegion(width, height, size) {
  const s = clamp(size, 0, 1);
  const w = Math.max(1, Math.round(width * s));
  const h = Math.max(1, Math.round(height * s));
  const x0 = Math.floor((width - w) / 2);
  const y0 = Math.floor((height - h) / 2);
  return { x0, y0, x1: x0 + w, y1: y0 + h };
}

// The plain average color of a rectangle (mean R, G, B), and that color in HSB.
// Unlike regionStats' vividness-weighted hue, this is the color a person would
// name for the patch as a whole: half red and half grey averages to a dull red.
export function meanColor(img, x0, y0, x1, y1) {
  const { data, width } = img;
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      r += data[i]; g += data[i + 1]; b += data[i + 2];
      n++;
    }
  }
  if (n) { r /= n; g /= n; b /= n; }
  return { r, g, b, ...rgbToHsv(r, g, b) };
}

// One voice from the average color of the center sample; a grey sample is silent.
export function centerCandidate(img, size, threshold, pitch) {
  const region = centerRegion(img.width, img.height, size);
  const c = meanColor(img, region.x0, region.y0, region.x1, region.y1);
  const vivid = c.s * c.v;
  const f = { hue: c.h, saturation: c.s, brightness: c.v, position: 0.5, height: 0.5, strength: clamp(vivid * 2, 0, 1) };
  return [voice('center', f, vivid >= threshold * 0.5, pitch, { x: 0.5, y: 0.5, rgb: [c.r, c.g, c.b], region })];
}

const cellBounds = (img, c, r, cols, rows) => [
  Math.floor((c * img.width) / cols), Math.floor((r * img.height) / rows),
  Math.max(Math.floor((c * img.width) / cols) + 1, Math.floor(((c + 1) * img.width) / cols)),
  Math.max(Math.floor((r * img.height) / rows) + 1, Math.floor(((r + 1) * img.height) / rows)),
];

// Each column's color is that of its most-moving cell: what is doing the moving.
export function motionCandidates(img, grid, cols, rows, threshold, pitch) {
  const out = [];
  for (let c = 0; c < cols; c++) {
    let m = 0, my = 0;
    for (let r = 0; r < rows; r++) {
      const v = grid[r * cols + c];
      if (v > m) { m = v; my = r; }
    }
    // Frame differences are small numbers: a hand crossing a cell moves it ~0.2.
    const strength = clamp(m * 3, 0, 1);
    const x = (c + 0.5) / cols;
    const y = (my + 0.5) / rows;
    const st = regionStats(img, ...cellBounds(img, c, my, cols, rows));
    const f = { ...colorFeatures(st), position: x, height: 1 - y, strength };
    out.push(voice(`m${c}`, f, strength >= threshold, pitch, { x, y }));
  }
  return out;
}

// The theremin's color is the average over a small patch around the spot, which
// a torch makes near white; a colored light gives it a hue.
export function centroidCandidate(img, spot, threshold, pitch) {
  const strength = clamp(spot.contrast * 1.5, 0, 1);
  const cx = Math.round(spot.x * img.width), cy = Math.round(spot.y * img.height);
  const r = Math.max(1, Math.round(img.width * 0.04));
  const c = meanColor(img, Math.max(0, cx - r), Math.max(0, cy - r), Math.min(img.width, cx + r), Math.min(img.height, cy + r));
  const f = { hue: c.h, saturation: c.s, brightness: c.v, position: spot.x, height: 1 - spot.y, strength };
  return [voice('spot', f, strength >= threshold, pitch, { x: spot.x, y: spot.y })];
}

// One column of the image as a chord: bands that are vivid, or brighter than the
// frame, sound. Top of the frame is the top of the range.
export function scannerCandidates(img, step, steps, bands, threshold, pitch, frameBrightness) {
  const out = [];
  for (let b = 0; b < bands; b++) {
    const st = regionStats(img, ...cellBounds(img, step, b, steps, bands));
    const strength = clamp(Math.max(st.vivid * 1.5, (st.brightness - frameBrightness) * 2), 0, 1);
    const y = (b + 0.5) / bands;
    const f = { ...colorFeatures(st), position: 1 - y, height: 1 - y, strength };
    out.push(voice(`s${b}`, f, strength >= threshold, pitch, { x: (step + 0.5) / steps, y }));
  }
  return out;
}

// Keep the strongest `max` candidates and silence the rest; two slots landing on
// the same key keep only the stronger, so a chord never doubles a note.
export function limitVoices(candidates, max) {
  const live = candidates
    .filter((c) => c.note !== null)
    .sort((a, b) => b.strength - a.strength);
  const keep = new Set();
  const keys = new Set();
  for (const c of live) {
    if (keep.size >= max) break;
    const k = Math.round(c.note);
    if (keys.has(k)) continue;
    keys.add(k);
    keep.add(c);
  }
  return candidates.map((c) => (keep.has(c) ? c : { ...c, note: null }));
}

// ---- Note lifecycle -------------------------------------------------------
//
// A camera never holds still, so a note has to want to change for `stableMs`
// before it does; the same debounce applies to note-off, which stops strips
// near the threshold from stuttering. With continuous pitch, a sounding slot
// follows its target every frame ('move') instead of debouncing.

const sameNote = (a, b) => (a === null && b === null) || (a !== null && b !== null && a === b);

export class SlotTracker {
  constructor() {
    this.slots = new Map();
  }

  update(desired, now, stableMs, continuous = false) {
    const events = [];
    const seen = new Set();
    for (const d of desired) {
      seen.add(d.slot);
      this.#step(d.slot, d.note, d.velocity ?? 0.8, now, stableMs, continuous, events);
    }
    for (const slot of this.slots.keys()) {
      if (!seen.has(slot)) this.#step(slot, null, 0, now, stableMs, continuous, events);
    }
    return events;
  }

  #step(slot, target, velocity, now, stableMs, continuous, events) {
    let s = this.slots.get(slot);
    if (!s) {
      s = { note: null, velocity: 0, pending: undefined, since: 0 };
      this.slots.set(slot, s);
    }
    if (continuous && s.note !== null && target !== null) {
      if (target !== s.note) events.push({ type: 'move', slot, from: s.note, note: target, velocity });
      s.note = target; s.velocity = velocity; s.pending = undefined;
      return;
    }
    if (sameNote(target, s.note)) {
      s.pending = undefined;
      if (target !== null) s.velocity = velocity;
      return;
    }
    // With continuous pitch the target moves every frame, so what has to hold
    // steady is whether a note is wanted at all, not its exact value; comparing
    // values kept a moving theremin from ever starting.
    const samePending = continuous ? (target === null) === (s.pending === null) : sameNote(target, s.pending);
    if (s.pending === undefined || !samePending) {
      s.pending = target;
      s.since = now;
    }
    if (now - s.since < stableMs) return;
    if (s.note !== null && target !== null) events.push({ type: 'move', slot, from: s.note, note: target, velocity });
    else if (s.note !== null) events.push({ type: 'off', slot, note: s.note });
    else events.push({ type: 'on', slot, note: target, velocity });
    s.note = target;
    s.velocity = velocity;
    s.pending = undefined;
  }

  // Sounding notes in slot order (slots are created left to right / top down).
  active() {
    const out = [];
    for (const [slot, s] of this.slots) if (s.note !== null) out.push({ slot, note: s.note, velocity: s.velocity });
    return out;
  }

  clear() {
    const events = [];
    for (const [slot, s] of this.slots) if (s.note !== null) events.push({ type: 'off', slot, note: s.note });
    this.slots.clear();
    return events;
  }
}

// ---- Arpeggiator ----------------------------------------------------------

export function arpSequence(notes, pattern, octaves) {
  if (!notes.length) return [];
  const base = pattern === 'order' ? [...notes] : [...notes].sort((a, b) => a - b);
  const seq = [];
  for (let o = 0; o < Math.max(1, octaves); o++) for (const n of base) seq.push(n + 12 * o);
  if (pattern === 'down') return seq.reverse();
  if (pattern === 'updown' && seq.length > 2) return [...seq, ...seq.slice(1, -1).reverse()];
  return seq;
}

export class Arpeggiator {
  constructor(rng = Math.random) {
    this.rng = rng;
    this.index = 0;
  }

  next(notes, pattern, octaves) {
    const seq = arpSequence(notes, pattern, octaves);
    if (!seq.length) return null;
    if (pattern === 'random') return seq[Math.floor(this.rng() * seq.length)];
    const note = seq[this.index % seq.length];
    this.index++;
    return note;
  }

  reset() {
    this.index = 0;
  }
}

// ---- MIDI encoding ---------------------------------------------------------

export function pitchBendValue(semitones, range) {
  return clamp(Math.round(8192 + (semitones / range) * 8192), 0, 16383);
}

export function midiMessage(type, channel, a, b = 0) {
  const ch = clamp(channel, 1, 16) - 1;
  switch (type) {
    case 'on': return [0x90 | ch, clamp(a, 0, 127), clamp(b, 1, 127)];
    case 'off': return [0x80 | ch, clamp(a, 0, 127), 0];
    case 'cc': return [0xb0 | ch, clamp(a, 0, 127), clamp(b, 0, 127)];
    case 'bend': return [0xe0 | ch, a & 0x7f, (a >> 7) & 0x7f];
    default: throw new Error(`unknown MIDI message ${type}`);
  }
}
