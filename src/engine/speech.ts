export interface SpeechManner {
  /** Such as `en-US`; any voice of the same language does. */
  language: string;
  rate: number;
  pitch: number;
}

/** Says a line out loud, one at a time. */
export interface Speaker {
  /** Call on a key or touch: before one, browsers let nothing be said, and nothing is set up. */
  unlock(): void;
  /** Whether there is a voice for the language. */
  canSpeak(language: string): boolean;
  readonly speaking: boolean;
  speak(text: string, manner: Readonly<SpeechManner>, volume: number): void;
  stop(): void;
}

type VoiceLike = Pick<SpeechSynthesisVoice, 'lang' | 'localService' | 'default'>;

/** `en_US` on some phones is `en-US` elsewhere. */
const tag = (lang: string): string => lang.replace('_', '-').toLowerCase();

/**
 * The best voice for a language, or null. Only voices on the device itself:
 * the others send every line to a server and need a connection.
 */
export function pickVoice<T extends VoiceLike>(voices: readonly T[], language: string): T | null {
  const wanted = tag(language);
  const fits = voices.filter((v) => v.localService && tag(v.lang).split('-')[0] === wanted.split('-')[0]);
  const score = (v: T): number => (tag(v.lang) === wanted ? 2 : 0) + (v.default ? 1 : 0);
  return fits.reduce<T | null>((best, v) => (!best || score(v) > score(best) ? v : best), null);
}

/** A line that has not begun after this long never will, ms: some browsers drop one without a word. */
const START_WITHIN_MS = 1500;

/** The voice of the device (Web Speech); silent where there is none. */
export class DeviceSpeaker implements Speaker {
  /** Kept while it is spoken: browsers forget one that nothing holds, and its `end` never comes. */
  private current: { said: SpeechSynthesisUtterance; begun: boolean; since: number } | null = null;

  private synth: SpeechSynthesis | null = null;
  /** The device's voices, asked for once: a phone can have hundreds, and a line comes while driving. */
  private voices: readonly SpeechSynthesisVoice[] = [];

  constructor(private readonly find: () => SpeechSynthesis | null = () => (typeof window !== 'undefined' ? (window.speechSynthesis ?? null) : null)) {}

  public unlock(): void {
    if (this.synth) return;
    this.synth = this.find();
    if (!this.synth) return;
    // Some browsers only look their voices up once asked, and iPhones speak only after a first word on a touch.
    this.voices = this.synth.getVoices();
    this.synth.addEventListener?.('voiceschanged', () => {
      this.voices = this.synth!.getVoices();
    });
    const nothing = new SpeechSynthesisUtterance(' ');
    nothing.volume = 0;
    this.synth.speak(nothing);
  }

  public canSpeak(language: string): boolean {
    return this.voiceFor(language) !== null;
  }

  public get speaking(): boolean {
    const { current } = this;
    if (!current) return false;
    if (current.begun ? !this.synth!.speaking : performance.now() - current.since > START_WITHIN_MS) this.stop();
    return this.current !== null;
  }

  public speak(text: string, manner: Readonly<SpeechManner>, volume: number): void {
    const voice = this.voiceFor(manner.language);
    if (!voice) return;
    this.stop();
    const said = new SpeechSynthesisUtterance(text);
    Object.assign(said, { voice, lang: voice.lang, rate: manner.rate, pitch: manner.pitch, volume });
    const current = { said, begun: false, since: performance.now() };
    this.current = current;
    const over = () => {
      if (this.current === current) this.current = null;
    };
    said.onstart = () => {
      current.begun = true;
    };
    said.onend = over;
    said.onerror = over;
    this.synth!.speak(said);
  }

  private voiceFor(language: string): SpeechSynthesisVoice | null {
    if (!this.synth) return null;
    // Some browsers have none at first, and not all of them tell when they do.
    if (this.voices.length === 0) this.voices = this.synth.getVoices();
    return pickVoice(this.voices, language);
  }

  public stop(): void {
    if (!this.current) return;
    this.current = null;
    this.synth!.cancel();
  }
}
