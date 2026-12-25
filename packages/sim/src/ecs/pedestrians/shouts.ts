import type { ECSWorld, EntityId } from '@metro/shared';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import type { PedestrianBrainComponent } from '../components';
import { ShoutEvent } from '../events';
import type { Reaction } from './reflexes';

const { shout: SHOUT } = PEOPLE_TUNING;

/** Who cries out, and when. The client plays it. */
export class PedestrianShouts {
  private quietSec = 0;

  public update(dt: number): void {
    this.quietSec = Math.max(0, this.quietSec - dt);
  }

  public react(world: ECSWorld, id: EntityId, ped: PedestrianBrainComponent, reaction: Reaction): void {
    if (!ped.voice || ped.shoutRestSec > 0 || this.quietSec > 0) return;
    ped.pauseSeed = (ped.pauseSeed * 1103515245 + 12345) % 2147483648;
    if (reaction === 'startle' && ped.pauseSeed / 2147483648 >= SHOUT.startledShare) return;
    ped.shoutRestSec = SHOUT.restSec;
    this.quietSec = SHOUT.apartSec;
    world.events.send(ShoutEvent, new ShoutEvent(id, ped.position.x, ped.position.y, ped.position.z, ped.voice.sound, ped.voice.pitch, reaction === 'dive'));
  }
}
