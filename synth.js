// A small polyphonic subtractive synth on Web Audio: two detuned oscillators,
// a resonant low-pass and an amplitude envelope per voice, into a feedback
// delay and a limiter. Voices are addressed by id: a held slot keeps its id so
// it can glide, and one-shot triggers (arp, scanner) get a fresh one.

import { midiToFreq } from './engine.js';

export class Synth {
  constructor(ctx, maxVoices) {
    this.ctx = ctx;
    this.maxVoices = maxVoices;
    this.voices = new Map();
    this.nextId = 0;
    this.expression = 0.5;
    this.p = {
      waveform: 'sawtooth', attack: 0.02, release: 0.35, cutoff: 2400,
      resonance: 4, filterMod: 0.6, glide: 0, delayMix: 0.25, volume: 0.5, enabled: true,
    };

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -10;
    this.limiter.ratio.value = 12;
    this.limiter.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.connect(this.limiter);

    this.delay = ctx.createDelay(2);
    this.delay.delayTime.value = 0.33;
    this.feedback = ctx.createGain();
    this.feedback.gain.value = 0.38;
    this.wet = ctx.createGain();
    this.delayTone = ctx.createBiquadFilter();
    this.delayTone.type = 'lowpass';
    this.delayTone.frequency.value = 3200;
    this.master.connect(this.delay);
    this.delay.connect(this.delayTone);
    this.delayTone.connect(this.feedback);
    this.feedback.connect(this.delay);
    this.delayTone.connect(this.wet);
    this.wet.connect(this.limiter);

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.limiter.connect(this.analyser);
  }

  setParams(p) {
    Object.assign(this.p, p);
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.p.enabled ? this.p.volume * 0.5 : 0, t, 0.03);
    this.wet.gain.setTargetAtTime(this.p.delayMix, t, 0.05);
    for (const v of this.voices.values()) {
      v.osc1.type = this.p.waveform;
      v.osc2.type = this.p.waveform;
      v.filter.Q.setTargetAtTime(this.p.resonance, t, 0.03);
    }
    this.#applyCutoff();
  }

  // The tempo-synced delay follows the clock: a dotted eighth reads as space.
  setTempo(bpm) {
    this.delay.delayTime.setTargetAtTime(Math.min(1.9, (60 / bpm) * 0.75), this.ctx.currentTime, 0.1);
  }

  // 0..1 from the picture (brightness, motion, height) opens or closes every
  // voice's filter around the base cutoff, up to +/-2 octaves.
  setExpression(e) {
    this.expression = e;
    this.#applyCutoff();
  }

  #cutoff() {
    const f = this.p.cutoff * Math.pow(2, (this.expression - 0.5) * 4 * this.p.filterMod);
    return Math.min(18000, Math.max(60, f));
  }

  #applyCutoff() {
    const t = this.ctx.currentTime;
    const f = this.#cutoff();
    for (const v of this.voices.values()) v.filter.frequency.setTargetAtTime(f, t, 0.05);
  }

  noteOn(id, note, velocity, when = this.ctx.currentTime) {
    if (this.voices.has(id)) this.noteOff(id, when, 0.01);
    if (this.voices.size >= this.maxVoices) {
      const oldest = this.voices.keys().next().value;
      this.noteOff(oldest, when, 0.01);
    }
    const ctx = this.ctx;
    const freq = midiToFreq(note);
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = osc2.type = this.p.waveform;
    osc1.frequency.setValueAtTime(freq, when);
    osc2.frequency.setValueAtTime(freq, when);
    osc2.detune.value = 7;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = this.#cutoff();
    filter.Q.value = this.p.resonance;
    const amp = ctx.createGain();
    const peak = 0.12 + 0.28 * velocity;
    amp.gain.setValueAtTime(0, when);
    amp.gain.linearRampToValueAtTime(peak, when + Math.max(0.003, this.p.attack));
    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(amp);
    amp.connect(this.master);
    osc1.start(when);
    osc2.start(when);
    this.voices.set(id, { osc1, osc2, filter, amp, note });
  }

  move(id, note, glide, when = this.ctx.currentTime) {
    const v = this.voices.get(id);
    if (!v) return;
    const freq = midiToFreq(note);
    const tau = Math.max(0.005, glide / 3);
    v.osc1.frequency.setTargetAtTime(freq, when, tau);
    v.osc2.frequency.setTargetAtTime(freq, when, tau);
    v.note = note;
  }

  noteOff(id, when = this.ctx.currentTime, release = this.p.release) {
    const v = this.voices.get(id);
    if (!v) return;
    this.voices.delete(id);
    const r = Math.max(0.005, release);
    v.amp.gain.cancelScheduledValues(when);
    v.amp.gain.setTargetAtTime(0, when, r / 4);
    v.osc1.stop(when + r * 2 + 0.05);
    v.osc2.stop(when + r * 2 + 0.05);
    v.osc1.onended = () => v.amp.disconnect();
  }

  trigger(note, velocity, when, duration) {
    const id = `t${this.nextId++}`;
    this.noteOn(id, note, velocity, when);
    this.noteOff(id, when + duration);
    return id;
  }

  allOff() {
    for (const id of [...this.voices.keys()]) this.noteOff(id, this.ctx.currentTime, 0.02);
  }
}
