import { clamp } from './math';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineSubOsc: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private screechGain: GainNode | null = null;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;

  public muted = false;
  private initialized = false;

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.28;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Engine synth (sawtooth + sub triangle through resonant lowpass)
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 320;
      filter.Q.value = 2.2;

      const eGain = ctx.createGain();
      eGain.gain.value = 0.14;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 55;

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 27.5;

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(eGain);
      eGain.connect(master);

      osc1.start();
      osc2.start();

      this.engineOsc = osc1;
      this.engineSubOsc = osc2;
      this.engineFilter = filter;
      this.engineGain = eGain;

      // Tire screech white noise generator
      const bufferSize = ctx.sampleRate;
      const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 1350;
      bandpass.Q.value = 4.5;

      const sGain = ctx.createGain();
      sGain.gain.value = 0;

      noiseSrc.connect(bandpass);
      bandpass.connect(sGain);
      sGain.connect(master);
      noiseSrc.start();
      this.screechGain = sGain;

      // Police siren oscillator
      const sirenOsc = ctx.createOscillator();
      sirenOsc.type = 'square';
      sirenOsc.frequency.value = 650;
      const sirenFilter = ctx.createBiquadFilter();
      sirenFilter.type = 'lowpass';
      sirenFilter.frequency.value = 1400;
      const sirenGain = ctx.createGain();
      sirenGain.gain.value = 0;

      sirenOsc.connect(sirenFilter);
      sirenFilter.connect(sirenGain);
      sirenGain.connect(master);
      sirenOsc.start();
      this.sirenOsc = sirenOsc;
      this.sirenGain = sirenGain;

      this.initialized = true;
    } catch {
      // Ignore browser audio errors
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.28, this.ctx.currentTime, 0.04);
    }
  }

  public update(
    rpmNorm: number,
    throttle: number,
    isDrifting: boolean,
    isHeavyVehicle: boolean,
    policeChasing: boolean,
    elapsedTime: number,
  ): void {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (this.engineOsc && this.engineSubOsc && this.engineFilter && this.engineGain) {
      const baseHz = isHeavyVehicle ? 34 : 52;
      const spanHz = isHeavyVehicle ? 95 : 175;
      const freq = baseHz + clamp(rpmNorm, 0, 1) * spanHz;
      this.engineOsc.frequency.setTargetAtTime(freq, now, 0.04);
      this.engineSubOsc.frequency.setTargetAtTime(freq * 0.5, now, 0.04);
      this.engineFilter.frequency.setTargetAtTime(220 + rpmNorm * 780 + throttle * 260, now, 0.05);
      this.engineGain.gain.setTargetAtTime(0.11 + throttle * 0.1 + rpmNorm * 0.06, now, 0.05);
    }

    if (this.screechGain) {
      this.screechGain.gain.setTargetAtTime(isDrifting ? 0.11 : 0, now, 0.04);
    }

    if (this.sirenOsc && this.sirenGain) {
      if (policeChasing) {
        const wail = 660 + Math.sin(elapsedTime * 5.2) * 230;
        this.sirenOsc.frequency.setTargetAtTime(wail, now, 0.03);
        this.sirenGain.gain.setTargetAtTime(0.055, now, 0.08);
      } else {
        this.sirenGain.gain.setTargetAtTime(0, now, 0.08);
      }
    }
  }

  public playImpact(intensity: number): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const vol = clamp(intensity, 0.08, 0.55);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140 + Math.random() * 40, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  /**
   * A car horn: two detuned square tones a major third apart through a
   * lowpass, held for about a third of a second. `volume` 0..1, `pitch` 1 for
   * a car (lower for a bus), `pan` -1 left .. 1 right.
   */
  public playHorn(volume: number, pitch = 1, pan = 0): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted || volume <= 0.01) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const hold = 0.32;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 2200 * pitch;
    filter.Q.value = 1.1;

    const gain = ctx.createGain();
    const peak = clamp(volume, 0, 1) * 0.07;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.015);
    gain.gain.setValueAtTime(peak, now + hold);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + hold + 0.07);

    filter.connect(gain);
    let out: AudioNode = gain;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      gain.connect(panner);
      out = panner;
    }
    out.connect(this.masterGain);

    for (const hz of [392, 494]) {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = hz * pitch;
      osc.detune.value = (Math.random() - 0.5) * 14;
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + hold + 0.08);
    }
  }

  public playCheckpoint(isFinish = false): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const notes = isFinish ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880];
    notes.forEach((hz, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      const t = now + idx * 0.075;
      osc.frequency.setValueAtTime(hz, t);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + 0.17);
    });
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
