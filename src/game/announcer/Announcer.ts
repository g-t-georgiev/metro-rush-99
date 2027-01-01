import type { Announcer as AnnouncerRules, AnnouncerMoment } from '@metro/content';
import type { Speaker } from '../../engine/speech';
import type { TelemetrySnapshot } from '../telemetry';
import { LineDeck } from './lineDeck';
import { type AnnouncedView, MomentWatcher } from './momentWatcher';

/** What the announcer has to do with the rest of the sound. */
export interface AnnouncerHost {
  /** How loud it is now, 0..1; 0 is silent. */
  volume(): number;
  /** The radio is this loud from now on, of what it was. */
  setMusicShare(share: number): void;
}

type View = AnnouncedView & Pick<TelemetrySnapshot, 'replayActive' | 'rewinding'>;

/** What was said last, for as long as it keeps others quiet. */
interface Said {
  priority: number;
  /** When it ended, s; null while it is being spoken. */
  endedAt: number | null;
}

/**
 * Says something about what happens: one line at a time, with a pause after
 * it that only something more important cuts short. A line that has to wait
 * is left out, as it would be old news.
 */
export class Announcer {
  private readonly watcher: MomentWatcher;
  private readonly decks = new Map<AnnouncerMoment, LineDeck>();
  private readonly quietTill = new Map<AnnouncerMoment, number>();
  private nowSec = 0;
  private said: Said | null = null;
  /** The time to beat while the event was driven: the new best replaces it at once. */
  private toBeatSec: number | null = null;

  constructor(
    private readonly rules: Readonly<AnnouncerRules>,
    private readonly speaker: Speaker,
    private readonly host: AnnouncerHost,
    private readonly random: () => number = Math.random,
  ) {
    this.watcher = new MomentWatcher(rules.watch);
  }

  public unlock(): void {
    this.speaker.unlock();
  }

  /** Whether this device has a voice for it. */
  public get hasVoice(): boolean {
    return this.speaker.canSpeak(this.rules.voice.language);
  }

  /** Call with each new state of the HUD, `dt` seconds after the last. */
  public update(view: View, dt: number): void {
    this.nowSec += dt;
    this.follow();
    if (view.replayActive || view.rewinding) {
      this.hush();
      return;
    }
    if (view.mission.status === 'active') this.toBeatSec = view.mission.timeToBeatSec;
    for (const moment of this.watcher.look(view, dt)) this.say(moment);
  }

  /** An event is over, driven to its end; `practice`: there was nothing to win, though a best time is still one. */
  public finished(won: boolean, elapsedSec: number, practice = false): void {
    const best = this.toBeatSec !== null && elapsedSec < this.toBeatSec;
    if (best || !practice) this.say(!won ? 'beaten' : best ? 'new-best' : 'won');
  }

  /** The player's car lost this much speed at once, m/s. */
  public crashed(deltaMs: number): void {
    if (deltaMs >= this.rules.watch.crashMs) this.say('crash');
  }

  public say(moment: AnnouncerMoment): void {
    const rules = this.rules.moments[moment];
    const volume = this.host.volume();
    if (!rules || volume <= 0 || (this.quietTill.get(moment) ?? 0) > this.nowSec) return;
    this.follow();
    if (this.said && rules.priority <= this.said.priority) return;
    if (this.random() >= rules.chance || !this.hasVoice) return;
    this.quietTill.set(moment, this.nowSec + rules.againSec);
    let deck = this.decks.get(moment);
    if (!deck) this.decks.set(moment, (deck = new LineDeck(rules.lines, this.random)));
    this.said = { priority: rules.priority, endedAt: null };
    this.speaker.speak(deck.next(), this.rules.voice, volume);
    this.host.setMusicShare(this.rules.musicShare);
  }

  /** Stops in the middle of a line, and forgets what it was looking at. */
  public hush(): void {
    this.watcher.forget();
    if (this.said?.endedAt === null) this.end();
  }

  private follow(): void {
    if (!this.said) return;
    if (this.said.endedAt === null) {
      if (!this.speaker.speaking || this.host.volume() <= 0) this.end();
    } else if (this.nowSec - this.said.endedAt >= this.rules.pauseSec) this.said = null;
  }

  private end(): void {
    this.speaker.stop();
    this.said!.endedAt = this.nowSec;
    this.host.setMusicShare(1);
  }
}
