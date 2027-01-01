import type { CourseNews } from '@metro/sim/game/missions';
import { MESSAGE_TIMES } from '../../game/content/messageTimes';
import { useNotice } from './useNotice';

function words(news: CourseNews): string {
  switch (news.what) {
    case 'bonus':
      return `+${news.sec} seconds`;
    case 'missed':
      return `${news.gates > 1 ? `${news.gates} gates` : 'Gate'} missed: ${news.sec} s lost`;
    case 'pit':
      return 'Car repaired, nitro full';
    case 'slalom':
      return '';
  }
}

/** Time won or lost on the course, and a repair at a pit gate. */
export function CourseNotice() {
  const [news, , shown] = useNotice('COURSE_NEWS', MESSAGE_TIMES.courseNewsSec);
  if (!shown || !news) return null;
  return (
    <div role="status" className={`hud-text text-[1.5em] font-bold ${news.what === 'missed' ? 'hud-accent' : ''}`}>
      {words(news)}
    </div>
  );
}
