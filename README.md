<p align="center">
  <img src="docs/icon.svg" width="256" height="256" alt="Reverse Synesthesia icon">
</p>

# Reverse Synesthesia

<!-- BADGES:START -->
![HTML, CSS, JS no build step](https://img.shields.io/badge/HTML,%20CSS,%20JS-no%20build%20step-e34f26?style=flat-square&logo=html5)
![Cloudflare Workers static assets](https://img.shields.io/badge/Cloudflare%20Workers-static%20assets-f38020?style=flat-square&logo=cloudflare)
[![Licence GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue?style=flat-square)](LICENSE.md)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](CONTRIBUTING.md)
<!-- BADGES:END -->

## Table of Contents

- [Description](#description)
- [Screenshots](#screenshots)
- [Features](#features)
- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
  - [Modes](#modes)
  - [Color to sound routing](#color-to-sound-routing)
  - [Pitch, voices and arpeggiator](#pitch-voices-and-arpeggiator)
  - [MIDI](#midi)
- [Troubleshooting](#troubleshooting)
- [Deployment](#deployment)
- [Architecture](#architecture)
- [Credits](#credits)
- [Contributing](#contributing)
- [License](#license)

## Description

People with synesthesia may see colors when they hear music. This goes the other
way: point a camera at something and hear it. Color, movement and light become
notes, live in the browser, played by a built-in synthesizer or sent to your own
instruments over MIDI.

**Try it at
[reverse-synesthesia.geoffmyers.com](https://reverse-synesthesia.geoffmyers.com).**
No camera handy? Choose **Start with test pattern**.

Nothing you film leaves your device. The page shrinks each frame to 64×48 pixels,
analyses it in the browser and throws it away. This is an experiment, not a
finished instrument.

## Screenshots

<p align="center">
  <img src="docs/screenshots/color-voices.png" width="100%" alt="Color voices mode on the test pattern: the frame is split into six strips, the two that are sounding outlined in their own color and labeled A#3 and C3, above a piano keyboard with those keys lit, and beside the control panel">
</p>

<p align="center"><em>Color voices: each strip of the picture plays the note its color stands for.</em></p>

<p align="center">
  <img src="docs/screenshots/scanner.png" width="70%" alt="Scanner sequencer mode: a bright column sweeps across the test pattern, with circles marking the notes it is playing">
  <img src="docs/screenshots/phone.png" width="24%" alt="The page on a phone-sized screen, with the picture on top and the controls below">
</p>

<p align="center"><em>Left: the Scanner reads the picture like a piano roll. Right: a phone-sized screen.</em></p>

These were captured in Chromium with the built-in test pattern, by the smoke test
(`npm run smoke -- --shots <dir>`).

## Features

- **Five ways to play**: color strips, an air piano that follows movement, a
  single color sample, a theremin for a phone torch, and a sequencer that scans
  the picture like a piano roll.
- **Two color-to-pitch mappings**: Scriabin's circle of fifths, or the spectrum
  as a chromatic scale.
- **Route color to sound yourself**: hue, saturation, brightness, position or
  height can each drive pitch, octave and loudness.
- **14 scales** in any key, plain semitones, or continuous pitch that glides.
- **Arpeggiator and clock**, internal or synced to MIDI clock.
- **Built-in synth**: two oscillators per voice, a resonant filter that the
  picture opens and closes, and a tempo-synced delay.
- **MIDI in and out**: play hardware or a DAW, send the picture as control
  changes, or hold a chord on a keyboard to choose the scale.
- **Camera, video file or test pattern** as the source.
- **No build step, no libraries, no tracking code.**

## Requirements

- A current browser with Web Audio.
- A camera, for camera input. Browsers allow it only on `https://` pages or on
  `localhost`.
- For MIDI: a browser with Web MIDI, such as Chrome or Edge. Safari does not have it.
- To serve it locally: any static file server, for example Python 3.
- To run the tests: **Node.js 22**.

## Installation

```bash
git clone https://github.com/geoffmyers/reverse-synesthesia.git
cd reverse-synesthesia
python3 -m http.server 8137
```

Then open <http://localhost:8137>. It needs a server because browsers refuse
module scripts from `file://`.

## Usage

Choose **Start with camera** or **Start with test pattern**, then pick a mode.
Headphones or speakers both work, because the page never listens to the
microphone. **Panic** stops every note. Your settings are remembered in the
browser; **Presets → Reset to defaults** clears them.

### Modes

| Mode | What it does | Voices |
|---|---|---|
| **Color voices** | Splits the picture into 1–16 vertical strips. A strip's hue picks the note, its brightness the octave, its vividness the loudness. Grey strips are silent. | Several |
| **Motion keys** | An air piano: movement in a column plays that column's key, low on the left. Hold still and the notes stop. | Several |
| **Center sample** | Averages the color in the middle of the picture and plays it as one note. **Sample size** sets how much of the picture counts. | One |
| **Light theremin** | Follows the brightest spot, such as a phone torch in a dim room. Left to right is pitch; height is loudness and filter. | One |
| **Scanner sequencer** | A playhead sweeps across in time. Bright or colorful areas under it sound, high at the top. | Several |

**Threshold** sets how strong a color, movement or light must be to sound.
**Stability** makes a note wait before it changes, which steadies a noisy camera.

### Color to sound routing

Each voice measures its own patch of the picture. Three menus decide what those
measurements do:

| Menu | Choices |
|---|---|
| **Pitch from** | Hue, saturation, brightness, position, height |
| **Octave from** | None, brightness, saturation, hue, position, height |
| **Velocity from** | Saturation, brightness, hue, mode intensity, position, height, fixed |

*Default* is the mode's own choice. Change it and, for example, Motion keys can
play the color of whatever moves.

When hue sets the pitch, it goes through **Hue to pitch**: *Scriabin* walks the
circle of fifths (red C, orange G, yellow D, green A), and *Spectrum* climbs the
chromatic scale.

### Pitch, voices and arpeggiator

- **Quantize** snaps notes to a scale or to semitones, or leaves pitch continuous.
- **Voicing** is polyphonic, with a limit on the number of voices, or monophonic,
  where a change of note glides.
- **Arpeggiate the held notes** works in every mode except the Scanner, which
  always steps on the same clock.
- **Clock** is internal, or follows MIDI clock from another device.

### MIDI

A web page can't create a MIDI port of its own. To play a DAW or software synth,
send to a virtual port: the IAC Driver on macOS, loopMIDI on Windows, or
`snd-virmidi` on Linux.

- **Out**: notes on the channel you choose. In one-voice modes, continuous pitch
  is sent as pitch bend for a ±2 semitone range. The picture is sent as control
  changes: brightness on CC 74, motion on CC 1, saturation on CC 71, hue on CC 16.
- **In**: the keys you hold become the scale, or the last key sets the root.

## Troubleshooting

| Problem | What to do |
|---|---|
| The button says "Camera needs HTTPS" | Open the page over `https://` or on `localhost`. |
| No sound in Color voices or Center sample | Grey is silent. Show it something colorful, or lower **Threshold**. |
| Notes stutter | Raise **Stability**. |
| No MIDI outputs listed | Create a virtual port (see [MIDI](#midi)), then turn **Enable Web MIDI** off and on. |

## Deployment

The live site is a [Cloudflare Worker with static
assets](https://developers.cloudflare.com/workers/static-assets/), but any static
host with HTTPS will do. For Cloudflare:

- `wrangler.toml` names the Worker and its domain. Both are the author's: change
  `name`, `account_id` and `routes` before deploying your own copy.
- `_headers` sets a strict Content-Security-Policy and allows the camera and MIDI
  for this page only.
- `.assetsignore` keeps the tests and these documents off the site.

```bash
npx wrangler@4 deploy
```

## Architecture

Each frame goes from the source to a small canvas, through the analysis in
`engine.js`, and out as note events to the synth and to MIDI.

| File | Role |
|---|---|
| `index.html` | Page, layout and controls |
| `app.js` | Sources, the frame loop, clock, output and drawing |
| `engine.js` | Picture to notes: no browser APIs, so it runs under Node in the tests |
| `synth.js` | The Web Audio synthesizer |
| `midi.js` | The Web MIDI wrapper |
| `config.json` | Scales, color mappings, modes, control-change numbers and defaults |
| `tests/` | Engine tests and a browser smoke test |

See [ARCHITECTURE.md](ARCHITECTURE.md) for how each part works.

## Credits

- The *Scriabin* mapping follows the color keyboard (*clavier à lumières*) that
  [Alexander Scriabin](https://en.wikipedia.org/wiki/Clavier_%C3%A0_lumi%C3%A8res)
  used in *Prometheus: The Poem of Fire*, spreading its circle of fifths evenly
  around the color wheel.
- Built on the browser's
  [Web Audio](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API) and
  [Web MIDI](https://developer.mozilla.org/en-US/docs/Web/API/Web_MIDI_API) APIs,
  with no libraries. The smoke test uses
  [Playwright](https://playwright.dev/) (Apache-2.0).
- The GitHub mark is from [Octicons](https://github.com/primer/octicons) (MIT).

Written by Geoff Myers ([geoffmyers.com](https://www.geoffmyers.com)).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md)
for setup, checks and how this repository is published.

## License

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See [LICENSE.md](LICENSE.md) for the full text of the GNU
General Public License.

SPDX-License-Identifier: `GPL-3.0-or-later`
