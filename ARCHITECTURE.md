# Architecture

Reverse Synesthesia is a static page. `index.html` loads `app.js` as an ES module,
which reads `config.json` and connects three parts that know nothing about each
other: `engine.js` (pixels to notes), `synth.js` (notes to sound) and `midi.js`
(notes to MIDI).

```
camera / video file / test pattern
        │  drawn at 640×480, then shrunk to 64×48
        ▼
engine.js   statistics → candidates → voice limit → SlotTracker
        │  on / off / move events            │ held notes
        ▼                                    ▼
synth.js and midi.js  ◄──────────  arpeggiator / scanner, on the clock
```

## From picture to notes

`app.js` runs the analysis up to 30 times a second.

1. **Statistics.** `regionStats` measures brightness, saturation and hue of a
   rectangle. Hue is a circular mean weighted by vividness, so red on both sides of
   the 0°/360° seam averages to red, and grey pixels don't dilute it. `motionGrid`
   compares each frame with the last; `brightSpot` finds the brightest area.
2. **Candidates.** Each mode returns one candidate per slot (a strip, a column, a
   scanner band) with the same features: hue, saturation, brightness, position,
   height and the mode's own strength. A slot is silent when its strength is under
   the threshold.
3. **Routing.** `voiceNote` and `voiceVelocity` turn features into pitch, octave
   and loudness. Hue picks a pitch class through the hue mapping. Any other source
   is a position across the range, or within one octave when something else picks
   the octave.
4. **Voice limit.** `limitVoices` keeps the strongest candidates and never doubles
   a key.
5. **Debouncing.** `SlotTracker` turns the wanted notes into `on`, `off` and `move`
   events. A change must hold for the **Stability** time first. With continuous
   pitch, a sounding note follows its target on every frame instead.

## Timing

Held modes play as events arrive. The Scanner and the arpeggiator run on a clock: a
20 ms timer schedules every step due in the next 100 ms against the audio clock, so
a busy frame doesn't disturb the rhythm. With MIDI clock selected, incoming ticks
(24 per quarter note) trigger the steps.

## Sound

Each voice in `synth.js` is two oscillators 7 cents apart, a resonant low-pass filter
and an envelope. All voices share a feedback delay set to a dotted eighth note and a
limiter. The picture moves the filter up to two octaves either way: motion in Motion
keys, height in the theremin, brightness elsewhere.

## MIDI

`engine.js` encodes the messages, and `midi.js` sends them. In one-voice modes,
continuous pitch is a note plus pitch bend. A change of note sends the new note
before releasing the old one, which keeps a monophonic synth legato.

## Configuration

Scales, hue mappings, mode descriptions and routing, step divisions,
control-change numbers and default settings are in `config.json`. Settings are kept
in `localStorage` and merged over the defaults.

## Privacy and security

Frames are read from a canvas and discarded; nothing is uploaded or stored. `_headers`
backs that up: scripts and connections are limited to the page's own origin, and only
the camera and MIDI permissions are granted. On the live site, Cloudflare adds its
analytics script to the page, and this policy blocks it on purpose.

## Tests

- `tests/engine.test.js` covers the engine under `node --test`: color averaging,
  scales, every mode, routing, debouncing, the arpeggiator, MIDI encoding, and
  that every default names something `config.json` defines.
- `tests/smoke.mjs` serves the folder with the headers from `_headers`, opens it in
  Chromium, plays every mode from the test pattern, starts a fake camera, and fails
  on a page error or a mode that makes no notes.

No test can say whether it sounds good.
