import { type Level, missionSteps } from '@metro/content';
import { smallGoalWords } from '../ui/smallGoalWords';
import { type BlockWords, stepWords } from './missionWords';

function Blocks({ label, blocks }: { label: string; blocks: BlockWords[] }) {
  if (blocks.length === 0) return null;
  return (
    <div>
      <div className="text-slate-500">{label}</div>
      <ul>
        {blocks.map((b, i) => (
          <li key={i} title={b.controls.length > 0 ? `Only this block may ${b.controls.join(' and ')}` : 'Goes with any other block'}>
            <span className="font-mono text-cyan-300">{b.type}</span> <span className="text-slate-300">{b.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What a mission is made of, step by step, and what is wrong or doubtful about it. */
export function MissionBlocks({ mission, faults, doubts }: { mission: Level['missions'][number]; faults: readonly string[]; doubts: readonly string[] }) {
  const steps = missionSteps(mission);
  return (
    <div className="space-y-2 border border-slate-800 bg-slate-950/60 p-2 text-xs" data-testid="mission-blocks">
      <h3 className="font-semibold text-slate-400">Made of</h3>
      {!steps && <p className="text-slate-500">{mission.kind === 'cruise' ? 'Free roam: no goal and no limits.' : 'Not complete yet.'}</p>}
      {steps?.map((step, i) => {
        const { goals, anyGoal, limits, scene } = stepWords(step);
        return (
          <div key={step.id} className="space-y-1">
            {steps.length > 1 && (
              <div className="font-semibold text-slate-200">
                {i + 1}. {mission.steps?.[i].title}
              </div>
            )}
            <Blocks label={anyGoal ? 'Any one of' : 'To do'} blocks={goals} />
            <Blocks label="Limits" blocks={limits} />
            {scene.length > 0 && <div className="text-slate-300">Scene: {scene.join(', ')}</div>}
          </div>
        );
      })}
      {mission.smallGoals && (
        <div>
          <div className="text-slate-500">Small goals, not needed to win</div>
          <ul className="text-slate-300">
            {mission.smallGoals.map((g) => (
              <li key={g.type}>{smallGoalWords(g.type === 'lead' ? { type: g.type, gate: 0, label: g.at } : g)}</li>
            ))}
          </ul>
        </div>
      )}
      {faults.map((f) => (
        <p key={f} role="alert" className="text-rose-300">
          {f}
        </p>
      ))}
      {doubts.map((d) => (
        <p key={d} className="text-amber-300">
          ⚠ {d}
        </p>
      ))}
    </div>
  );
}
