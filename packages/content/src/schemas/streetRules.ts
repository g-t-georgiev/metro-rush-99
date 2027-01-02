import { z } from 'zod';
import { ContentFormat } from '../kinds';
import { byTime, header, NonNegative, Positive, ThinkRate, Unit } from './common';

/** Never more parked cars than this around the player, whatever the time and difficulty say. */
export const MAX_PARKED_CARS = 80;

/** What all drivers and walkers in the streets go by, whatever they drive. The game reads the one with id `default`. */
export const StreetRules = z.strictObject({
  ...header(ContentFormat.StreetRules),
  signals: z
    .strictObject({
      greenSec: Positive.describe('green for this long, s'),
      amberSec: Positive.describe('then amber, s'),
      allRedSec: NonNegative.describe('then red both ways, s, before the other way gets its green'),
      plan: z
        .strictObject({
          closeCars: Positive.describe('where fewer cars than this can wait between two crossings, they are one crossing with one plan'),
          carM: Positive.describe('room a waiting car takes up, its gap included, m'),
          minGreenSec: Positive.describe('no phase is shorter than this, s; else the cycle gets longer'),
          maxRedSec: Positive.describe('nobody should wait longer than this for green, s: a group of close crossings that takes longer is split'),
          clearMs: Positive.describe('the last car in is taken to drive on this fast, m/s: it has to be out of the way of the next'),
          startMs: Positive.describe('the first of the next is taken to come this fast, m/s'),
          nearM: Positive.describe('a plan in a level belongs to the crossing no further than this from its place, m'),
        })
        .describe('how the lights of a crossing share the time; all cycles are as long as two phases, or a multiple of that'),
      far: z
        .strictObject({
          minM: Positive.describe('at least this far past the stop line, m'),
          maxM: Positive.describe('and no further, m'),
          asideDeg: Positive.max(60).describe('its lamps are no further than this to the side of where a waiting driver looks, degrees'),
          offRoadM: z.array(Positive).min(1).describe('the post stands this far off every road, m: the first that has room'),
          nextM: Positive.describe('none where the next crossing with lights ahead is nearer than this, middle to middle, m: it would be taken for its light'),
          nextCos: Unit.describe('a crossing counts as ahead within this angle of the way the driver looks (its cosine)'),
          clearM: NonNegative.describe('free ground between it and any other post or a crosswalk, m'),
          markerM: NonNegative.describe('and around the places of missions, m'),
          walkM: NonNegative.describe('and beside the paths people walk, m'),
        })
        .refine((f) => f.minM < f.maxM, 'minM has to be less than maxM')
        .describe('the second light of a road, across the crossing'),
      react: z
        .strictObject({
          checkSec: Positive.describe('every crossing looks round this often, s'),
          standingMs: Positive.describe('a car slower than this stands, m/s'),
          queueM: Positive.describe('and waits at the light if it is no further than this before the stop line, m'),
          waitSec: NonNegative.describe('one that has waited this long gets green sooner, s'),
          gapSec: Positive.describe('if nobody who has green would be at the stop line within this, s'),
          gainSec: NonNegative.describe('and only if it saves them at least this, s'),
        })
        .describe('green sooner for cars that wait while nobody comes the other way; the plan then goes on where it would have been'),
      onCall: z
        .strictObject({
          police: z.boolean().describe('whether the police in a chase are on call; if not, they change no light'),
          minMs: NonNegative.describe('only for one at least this fast, m/s'),
          aheadSec: Positive.describe('their road turns green this long before they are at the stop line, s'),
          leastGreenSec: NonNegative.describe('the green of the others lasts at least this long, s'),
          holdSec: Positive.describe('of two who come from different sides the first has it for this long, s'),
        })
        .describe('green for those on a call, before they get to the light'),
      drawn: z
        .strictObject({
          wholeM: Positive.describe('lights this near the camera are drawn whole, m'),
          lampM: Positive.describe('further off only the lamp over the road, up to this, m; past it nothing'),
          againM: Positive.describe('they are picked again once the camera has moved this far, m'),
        })
        .refine((d) => d.wholeM < d.lampM, 'wholeM has to be less than lampM')
        .describe('how far off the lights are drawn'),
    })
    .describe('traffic lights'),
  makeWay: z
    .strictObject({
      minSpeedMs: Positive.describe('without a honk only for a player at least this fast, m/s'),
      closingMs: Positive.describe('and faster than them by this, m/s'),
      overlapM: NonNegative.describe('in the way are only cars the player would touch or miss by less than this, m'),
      centerM: NonNegative.describe('a player no further to one side than this is straight behind: they go right, else left, m'),
      forSec: Positive.describe('aside for this long, s, and until the player is past'),
      pace: Unit.describe('once aside, at this share of their usual pace'),
      backMs: Positive.describe('back to their lane at up to this, m/s'),
      againSec: NonNegative.describe('and not again for this long, s'),
      curbM: NonNegative.describe('up to this far over the curb, m'),
      maxShiftM: Positive.describe('but never further aside than this, m'),
      peopleM: NonNegative.describe('nor within this of somebody on foot, m'),
    })
    .describe('pulling over for the player; how soon is under `makeWay` of the difficulty'),
  lanes: z
    .strictObject({
      turnRad: Positive.describe('a way on that bends by less than this goes straight on and may be taken from either lane of a one-way road, rad'),
      changeM: NonNegative.describe('drivers get over to the lane for their turn no later than this far before the line where cars stop, m; after that they go on by a way their own lane leads to'),
      sidePerM: Positive.max(1).describe('and by so much to the side for each meter they drive, m'),
      gapM: NonNegative.describe('only if nobody in that lane is within this of their bumpers, m,'),
      closingSec: NonNegative.describe('or would be after this long, s'),
      sideM: NonNegative.describe('nor within this of their side once they are there, m'),
      oncomingM: Positive.describe('where the left lane of a one-way road is this near to the lane of a road the other way, middle to middle, drivers keep to the right one, m'),
      leftM: Positive.describe('and get over for a left turn there only from this far before the line where cars stop, m'),
      metMs: Positive.describe('a long vehicle waits before a right turn into a two-way road for whoever comes toward it there at this speed or more, m/s,'),
      metM: NonNegative.describe('this near the junction, m,'),
      metSec: NonNegative.describe('or as near as they drive in this long, s,'),
      metSideM: Positive.describe('up to this far on their side of the middle, m'),
    })
    .describe('which lane of a one-way road a turn is taken from: right turns from the right one, left turns from the left one'),
  think: ThinkRate.describe('how often drivers in traffic think; one who was hit or honked at does at once'),
  jam: z
    .strictObject({
      afterSec: Positive.describe('a driver who has stood at a green light for this long, s,'),
      clearSec: Positive.describe('drives on without minding the junction for this long, s'),
      gapM: Positive.describe('a patrol that has waited as long where it has to give way then lets only those go first who are this near to the junction, m'),
    })
    .describe('cars that block each other'),
  horn: z
    .strictObject({
      oncomingSec: NonNegative.describe('someone coming at them on their side, for this long, s'),
      playerSec: NonNegative.describe('the player in their way, s'),
      queueSec: NonNegative.describe('a queue that does not move, s'),
      restSec: NonNegative.describe('and then not again for about this long, s'),
      heardM: Positive.describe('heard this far off, m'),
    })
    .describe('when drivers honk'),
  exits: z
    .strictObject({
      gate: z.boolean().describe('the barrier across a road out of town lifts for traffic, which drives on out of sight; false: it stays shut, and cars wait there until nobody sees them'),
      unseenM: NonNegative.describe('a driver nobody sees at the end of such a road comes back in by another at once, if the player is at least this far off, m'),
      gateMs: Positive.describe('how fast they drive through the gate, m/s'),
      outM: Positive.max(270).describe('this far past the edge they are taken out, seen or not, m (the road is drawn 280 m on)'),
      raisedOutM: Positive.max(195).describe('and on a raised road, m (drawn 200 m on)'),
      downGrade: Positive.max(0.2).describe('how steeply a low raised road comes down to the ground past the edge, m per m: before it meets another road out of town'),
      openM: Positive.describe('the gate lifts for a car within this of it on its way out, m'),
      openSec: Positive.describe('which takes so long, s'),
      liftDeg: Positive.max(90).describe('how far it lifts, degrees'),
      armAtM: Positive.describe('how high its arms are while it is shut, m,'),
      armHighM: Positive.describe('how high each arm is from edge to edge, m,'),
      armThickM: Positive.describe('and how thick, m'),
    })
    .describe('roads out of town'),
  trips: z
    .strictObject({
      places: z.number().int().min(1).max(60).describe('junctions in town that drivers go to, spread over the city'),
      exits: z.number().int().min(0).max(60).describe('and roads out of town'),
      perStep: z.number().int().min(50).describe('junctions looked at per step while the distances are worked out, after a city has loaded'),
      choices: z.number().int().min(1).max(10).describe('of so many places a driver takes the one whose way there leads nearest past the player'),
      leastM: NonNegative.describe('nowhere nearer than this by road, m'),
      arriveM: NonNegative.describe('there once this near by road, m'),
      detourCost: NonNegative.describe('what each metre further than the shortest way counts against a way on at a junction (see `routing` in the traffic profiles)'),
      mostDetourM: Positive.describe('detours longer than this count no more, m'),
      awayM: Positive.describe('a driver this far from the player makes another plan, m'),
      pastM: Positive.describe('unless the way there leads within this of the player, m'),
    })
    .describe('where drivers go'),
  moving: byTime(NonNegative).describe('moving cars by time of day, times the usual number; 1 is the usual, and there are never more than the level has. Each difficulty has a factor of its own on top (`cars.moving`)'),
  parked: z
    .strictObject({
      share: byTime(Unit).describe('how full the curbs are by time of day: 0 is an empty curb, 1 every place taken. A higher number keeps the places of a lower one and adds more. Each difficulty has a factor of its own on top (`cars.parked`)'),
      cars: byTime(z.number().int().min(0).max(MAX_PARKED_CARS)).describe('and at most so many parked cars around the player at once, by time of day; with a higher share this has to go up as well. Fewer with less traffic and on a slow device'),
      spacingM: Positive.describe('from one place to the next, m'),
      curbM: Positive.describe('from the middle of a parked car to the curb, m'),
      freeM: Positive.describe('at least this much of the street stays free beside them, m: a narrow one has them on one side or not at all'),
      junctionM: NonNegative.describe('none within this of where cars wait at a junction, m'),
      missionM: NonNegative.describe('nor of a start, checkpoint or other place of a mission, m'),
      startM: NonNegative.describe('nor this near the start of one, where cars set off side by side, m'),
      mostLengthM: Positive.describe('longer vehicles never park there, m'),
      fillM: Positive.describe('they stand within this of the player, m'),
      ahead: z.strictObject({
        wideM: Positive.describe('places this near the line the player drives along, m, ...'),
        counts: Positive.max(1).describe('... count as this share of how far off they are, so that the street ahead fills up beyond the haze'),
      }),
      dropM: Positive.describe('and are gone, unseen, beyond this, m'),
      alarmSec: NonNegative.describe('one that was hit flashes its lights for this long, s'),
      knockedM: Positive.describe('moved further than this from its place it has been hit, m'),
      leave: z
        .strictObject({
          everySec: z.tuple([Positive, Positive]).describe('one drives off about this often, s'),
          signalSec: Positive.describe('after signaling for this long, s'),
          playerM: Positive.describe('never with the player nearer than this, m'),
          withinM: Positive.describe('nor further than this, m'),
          policeM: Positive.describe('nor with a police car after somebody within this, m'),
          behindM: Positive.describe('and only with nobody this far behind in the lane, m'),
          aheadM: Positive.describe('or ahead at the curb, m'),
        })
        .describe('cars that pull out'),
    })
    .describe('cars at the curb'),
});
export type StreetRules = z.infer<typeof StreetRules>;
