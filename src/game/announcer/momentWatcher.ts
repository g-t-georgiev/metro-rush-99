import type { Announcer, AnnouncerMoment } from '@metro/content';
import type { TelemetrySnapshot } from '../telemetry';

/** What the announcer looks at. */
export type AnnouncedView = Pick<TelemetrySnapshot, 'mission' | 'standings' | 'policeChasing' | 'airborne'>;

type Rules = Readonly<Announcer['watch']>;

/** An event or step with fewer checkpoints than this has no "last one" worth a word. */
const GATES_FOR_LAST = 4;

const runOf = ({ mission }: AnnouncedView): string => `${mission.missionId}/${mission.stage?.id ?? ''}`;

/**
 * Finds the moments worth a line by looking at the HUD's numbers again and
 * again. It only compares: after `forget` (a rewind, a replay) the next look
 * says nothing, so that nothing that merely jumped is taken for news.
 */
export class MomentWatcher {
  private last: AnnouncedView | null = null;
  private leading: boolean | null = null;
  /** How long somebody else than before has led, s. */
  private changedSec = 0;
  private airSec = 0;
  private shortSaid = false;

  constructor(private readonly rules: Rules) {}

  public forget(): void {
    this.last = null;
    this.changedSec = 0;
    this.airSec = 0;
  }

  /** The moments since the last look, `dt` seconds ago. */
  public look(now: AnnouncedView, dt: number): AnnouncerMoment[] {
    const { last } = this;
    this.last = now;
    if (!last) {
      this.leading = leads(now);
      this.shortSaid = isShort(now, this.rules);
      return [];
    }
    const out: AnnouncerMoment[] = [];
    if (runOf(now) !== runOf(last) || now.mission.elapsedSec < last.mission.elapsedSec) {
      this.leading = null;
      this.changedSec = 0;
      this.shortSaid = false;
    } else this.event(last, now, dt, out);
    if (now.mission.status === 'active' && last.mission.status !== 'active') out.push('start');

    if (now.policeChasing && !last.policeChasing) out.push('chase');
    // An arrest ends a chase as well, but nobody got away.
    if (!now.policeChasing && last.policeChasing && now.mission.failReason === null && now.mission.status === last.mission.status) out.push('escaped');

    if (now.airborne) this.airSec += dt;
    else {
      if (this.airSec >= this.rules.jumpSec) out.push('jump');
      this.airSec = 0;
    }
    return out;
  }

  private event(last: AnnouncedView, now: AnnouncedView, dt: number, out: AnnouncerMoment[]): void {
    const [m, was] = [now.mission, last.mission];
    if (m.status === 'failed' && was.status !== 'failed') {
      out.push(m.failReason === 'time' ? 'time-up' : m.failReason === 'wrecked' ? 'wrecked' : m.failReason === 'busted' ? 'busted' : 'failed');
      return;
    }
    if (m.status !== 'active' || was.status !== 'active') return;
    const finalLap = m.lap >= m.totalLaps;
    if (m.lap > was.lap && finalLap) out.push('last-lap');
    if (finalLap && m.totalCheckpoints >= GATES_FOR_LAST && m.checkpointIndex === m.totalCheckpoints - 1 && was.checkpointIndex < m.checkpointIndex) out.push('last-gate');
    if (!this.shortSaid && isShort(now, this.rules)) {
      this.shortSaid = true;
      out.push('time-short');
    }

    const leading = leads(now);
    if (leading === null) return;
    if (m.elapsedSec < this.rules.openingSec || this.leading === null) this.leading = leading;
    if (leading === this.leading) {
      this.changedSec = 0;
      return;
    }
    this.changedSec += dt;
    if (this.changedSec < this.rules.leadSec) return;
    this.leading = leading;
    this.changedSec = 0;
    out.push(leading ? 'lead' : 'lead-lost');
  }
}

/** Whether the player is first; null outside a race against others. */
function leads({ standings }: AnnouncedView): boolean | null {
  return standings && standings.length > 1 ? standings[0].me : null;
}

function isShort({ mission }: AnnouncedView, rules: Rules): boolean {
  return mission.status === 'active' && mission.timeRemainingSec > 0 && mission.timeRemainingSec <= rules.shortSec;
}
