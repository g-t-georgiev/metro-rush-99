import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { formatRaceTime } from '@metro/shared';
import { type GateSplitHud, isEventRunning, type MissionFailReason, type MissionHudState, type MissionKind } from '@metro/sim/game/missions';
import type { TimeTrialResult } from '../../game/timeTrial';
import { useGameWorld } from '../../hooks';
import { smallGoalWords } from '../smallGoalWords';
import { formatOrdinal } from '../format';
import { setupWords } from '../menu/RaceSetupPanel';
import { useTelemetry } from '../useTelemetry';
import { duelLine } from './duelText';
import type { HudLayout } from './hudLayout';
import { formatClock } from './hudReadouts';
import { NoteButton } from './NoteButton';
import { offerName, raceOffer } from './RaceOffer';

/** What a mission has to say in words, and its buttons: the start, how it ended, the time trial, a street challenge. The numbers are on the canvas (`DriveHud`). */
export function MissionNotes({ layout }: { layout: HudLayout }) {
  const world = useGameWorld();
  const { mission, difficulty, trial, stickShiftMode, cleanShifts, overRevEvents, engineHealth, roamers, replayAvailable, offer, duel, toGoM } = useTelemetry((s) => ({
    mission: s.mission,
    difficulty: s.difficulty,
    trial: s.timeTrial,
    stickShiftMode: s.stickShiftMode,
    cleanShifts: s.cleanShifts,
    overRevEvents: s.overRevEvents,
    engineHealth: s.engineHealth,
    roamers: s.roamers,
    replayAvailable: s.replayAvailable,
    offer: raceOffer(s),
    duel: s.duel,
    toGoM: s.duel?.finish ? Math.round(Math.hypot(s.duel.finish.x - s.playerX, s.duel.finish.z - s.playerZ)) : 0,
  }));
  const over = mission.resultShown;
  const won = mission.status === 'completed' && (mission.totalRacers < 2 || mission.racePosition === 1);
  const freeRoam = !isEventRunning(mission);
  const practice = !!mission.setup?.practice;
  const { challenge } = roamers;
  const duelNews = duel && duelLine(duel, toGoM);

  return (
    <div data-hud="mission" className="hud-text flex w-full flex-col gap-1 text-[1em] leading-tight">
      {mission.status === 'idle' && mission.kind !== 'cruise' && (
        <>
          <div className="text-[1.25em] font-bold">{mission.title}</div>
          {mission.stage && (
            <div className="font-bold">
              Step {mission.stage.index + 1} of {mission.stage.count}: {mission.stage.title}
            </div>
          )}
          {!practice && <div>Difficulty: {difficultyLevel(difficulty).name}</div>}
          {mission.setup && <div>{practice ? ['Practice: no opponents, no time limit', setupWords(mission.setup)].filter(Boolean).join(', ') : `Your own race: ${setupWords(mission.setup)}`}</div>}
          {!trial && mission.timeToBeatSec !== null && <div>Time to beat: {formatRaceTime(mission.timeToBeatSec * 1000)}</div>}
          <SmallGoalLines mission={mission} />
          <div>{START_TEXT[mission.kind] ?? 'Hit the throttle to start the clock.'}</div>
        </>
      )}
      {over && (
        <>
          <div className="text-[1.5em] font-bold">
            {mission.status === 'completed'
              ? mission.stage && won
                ? 'Mission complete'
                : practice
                ? `Practice done in ${formatClock(mission.elapsedSec)}`
                : mission.totalRacers > 1
                ? `Finished ${formatOrdinal(mission.racePosition)} in ${formatClock(mission.elapsedSec)}`
                : `${WIN_TEXT[mission.kind] ?? 'Finished'} in ${formatClock(mission.elapsedSec)}`
              : FAIL_TEXT[mission.failReason ?? 'time']}
          </div>
          {won && <SmallGoalLines mission={mission} />}
          {practice && <PracticeSplits splits={mission.allSplits} />}
          {(mission.setup || mission.own) && won && !practice && <div>Your own race, so no win for the garage</div>}
          {stickShiftMode && mission.status === 'completed' && engineHealth >= 80 && overRevEvents <= 2 && <div className="hud-accent">Clean shift bonus</div>}
          <div className="hud-actions">
            <NoteButton onClick={() => world?.restartMission()}>Retry</NoteButton>
            {practice ? (
              <NoteButton onClick={() => world?.raceAfterPractice()}>Race it now</NoteButton>
            ) : (
              <NoteButton onClick={() => world?.cycleMission()}>Next event</NoteButton>
            )}
            {replayAvailable && <NoteButton onClick={() => world?.enterReplayTheatre()}>Replay</NoteButton>}
          </div>
        </>
      )}
      {mission.split && mission.allSplits.length === 0 && <SplitLine split={mission.split} />}
      {trial && (
        <div className="text-[0.875em]">
          {trial.ghost ? `Against ${trial.ghost.name}, ${formatRaceTime(trial.ghost.timeMs)}` : 'Time trial, no ghost'}
          {trial.personalBestMs !== null && `. Your best ${formatRaceTime(trial.personalBestMs)}`}
        </div>
      )}
      {trial?.result && <TrialResultLine result={trial.result} />}
      {trial && (over || mission.status === 'idle') && (
        <div className="hud-actions">
          <NoteButton onClick={() => world?.stopTimeTrial()}>Leave time trial</NoteButton>
        </div>
      )}
      {freeRoam && challenge && (
        <div>
          {challenge.status === 'active'
            ? `Racing ${challenge.roamerName}: ${Math.round(challenge.distanceRemainingM)} m to go`
            : `${challenge.status === 'won' ? 'You beat' : 'You lost to'} ${challenge.roamerName}`}
        </div>
      )}
      {duelNews && <div>{duelNews}</div>}
      {offer && !layout.offer && (
        <>
          <div>
            {offerName(offer)} in a {offer.vehicleName}, {Math.round(offer.distanceM)} m away
          </div>
          <div className="hud-actions">
            <NoteButton onClick={() => world?.raceNearby()}>
              {'peerId' in offer ? 'Ask to race' : 'Race them'}
              {!layout.touch && ' (B)'}
            </NoteButton>
          </div>
        </>
      )}
      {stickShiftMode && !over && <div className="text-[0.875em]">{cleanShifts} clean shifts</div>}
    </div>
  );
}

/** The event's small goals: before the start all of them, after a win how each went. One reached in an earlier win stays reached. */
function SmallGoalLines({ mission: { missionId, smallGoals, resultShown } }: { mission: Pick<MissionHudState, 'missionId' | 'smallGoals' | 'resultShown'> }) {
  const world = useGameWorld();
  return smallGoals.map(({ goal, state }) => {
    const before = world?.progression.isSmallGoalDone(missionId, goal.type);
    const now = resultShown ? (state === 'done' ? 'done' : before ? 'done before' : 'not yet') : before ? 'done' : null;
    return (
      <div key={goal.type} className={now === 'done' && resultShown ? 'font-bold' : ''}>
        Small goal: {smallGoalWords(goal)}
        {now && ` (${now})`}
      </div>
    );
  });
}

/** How the kinds that are not a race against the clock begin. */
const START_TEXT: Partial<Record<MissionKind, string>> = {
  escape: 'Lose every cop on your tail.',
  hide: 'Keep out of sight until the clock is full. While the police are after you it stands still.',
  stunt: 'Jump and drift for points.',
};

/** What was done, for the kinds that end on no finish line. */
const WIN_TEXT: Partial<Record<MissionKind, string>> = {
  escape: 'Got away',
  hide: 'Stayed hidden',
};

/** Why a mission was lost, as the banner says it. */
const FAIL_TEXT: Record<MissionFailReason, string> = {
  time: 'Out of time',
  wrecked: 'Wrecked',
  cargo: 'Cargo destroyed',
  busted: 'Busted',
  lost: 'Lost them',
  spotted: 'Spotted. They made you',
};

/** The way there bit by bit, to see where time was lost against the best practice run. */
function PracticeSplits({ splits }: { splits: readonly GateSplitHud[] }) {
  return (
    <div data-testid="practice-splits" className="text-[0.875em]">
      {splits.map((split) => (
        <div key={split.gate} className="mx-[0.4em] inline-block">
          <SplitLine split={split} />
        </div>
      ))}
    </div>
  );
}

/** The time at the gate just passed, and how it compares with the best run (or the ghost). */
function SplitLine({ split }: { split: GateSplitHud }) {
  const { deltaSec } = split;
  return (
    <div>
      {split.label} {formatRaceTime(split.timeSec * 1000)}
      {deltaSec !== null && (
        <span className={`ml-[0.2em] font-bold ${deltaSec > 0 ? 'hud-accent' : ''}`}>
          {deltaSec <= 0 ? ' -' : ' +'}
          {Math.abs(deltaSec).toFixed(2)}
        </span>
      )}
    </div>
  );
}

/** Where a finished time trial stands: being checked, on the board, kept here only, waiting for the server, refused or given up. */
function TrialResultLine({ result }: { result: TimeTrialResult }) {
  switch (result.phase) {
    case 'checking':
      return <span>{formatRaceTime(result.timeMs)}: checking with the server…</span>;
    case 'saved':
      return (
        <span>
          {formatRaceTime(result.timeMs)}: {result.personalBest ? 'new best, ' : ''}#{result.rank} on the leaderboard
        </span>
      );
    case 'local':
      return (
        <span>
          {formatRaceTime(result.timeMs)}
          {result.personalBest ? ': new personal best' : ''} (no leaderboard offline)
        </span>
      );
    case 'queued':
      return (
        <span className="hud-accent">
          {formatRaceTime(result.timeMs)}
          {result.personalBest ? ': new personal best' : ''}. Offline: posted to the leaderboard when you're back online
        </span>
      );
    case 'refused':
      return <span className="hud-accent">{formatRaceTime(result.timeMs)} not posted: {result.reason}</span>;
    case 'aborted':
      return <span className="hud-accent">Run void: {result.reason}. Retry to go again.</span>;
  }
}
