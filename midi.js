// Thin Web MIDI wrapper. A browser cannot publish a MIDI port of its own, so
// "using the page as a MIDI device" means sending to a port the OS provides:
// the IAC Driver on macOS, loopMIDI on Windows, `snd-virmidi` on Linux, or any
// hardware synth. A DAW then listens on the other end of that port.

export class MidiPort {
  constructor() {
    this.access = null;
    this.output = null;
    this.input = null;
    this.onMessage = null;
    this.onChange = null;
  }

  get supported() {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  async init() {
    if (this.access) return this.access;
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this.onChange && this.onChange();
    return this.access;
  }

  outputs() {
    return this.access ? [...this.access.outputs.values()] : [];
  }

  inputs() {
    return this.access ? [...this.access.inputs.values()] : [];
  }

  setOutput(id) {
    this.output = this.outputs().find((o) => o.id === id) || null;
  }

  setInput(id) {
    if (this.input) this.input.onmidimessage = null;
    this.input = this.inputs().find((i) => i.id === id) || null;
    if (this.input) this.input.onmidimessage = (e) => this.onMessage && this.onMessage(e.data, e.timeStamp);
  }

  send(bytes, timestamp) {
    if (!this.output) return;
    try {
      this.output.send(bytes, timestamp);
    } catch (err) {
      console.warn('MIDI send failed', err);
    }
  }
}
