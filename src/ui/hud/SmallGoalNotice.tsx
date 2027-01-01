import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { smallGoalWords } from '../smallGoalWords';
import { useNotice } from './useNotice';

/** A small goal of the event was reached, or is out of reach now. */
export function SmallGoalNotice() {
  const [news, , shown] = useNotice('SMALL_GOAL', MESSAGE_TIMES.smallGoalSec);
  if (!shown || !news) return null;
  const lost = news.state === 'lost';
  return (
    <div role="status" className="hud-text text-center text-[1em]">
      <span className={lost ? 'hud-accent' : 'font-bold'}>
        Small goal {lost ? 'missed' : 'done'}: {smallGoalWords(news.goal)}
      </span>
    </div>
  );
}
