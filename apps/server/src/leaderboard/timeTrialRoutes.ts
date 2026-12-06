import { createHash } from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import { ContentFormat } from '@metro/content';
import {
  cleanDriverName,
  GhostRecordDTO,
  parseRunRecording,
  RunVerdictDTO,
} from '@metro/shared';
import type { StorageController } from '@metro/storage';
import { bakeLevel } from '../../../../src/game/cityBake';
import { GAME_CONTENT } from '../../../../src/game/content/catalog';
import { timeTrialTrack } from '../../../../src/game/content/levels';
import { missionsFromLevel } from '../../../../src/game/missions';
import { replayRun, ReplayLevel } from '../../../../src/sim/ghostReplay';
import { rateLimitWrites } from '../StorageRoutes';

export type ReplayLevelLookup = (levelId: string) => ReplayLevel | null;

const levelCache = new Map<string, ReplayLevel | null>();

/** The game's bundled levels, baked once each. */
export const contentReplayLevel: ReplayLevelLookup = (levelId) => {
  if (levelCache.has(levelId)) return levelCache.get(levelId)!;
  const level = GAME_CONTENT.get(ContentFormat.Level, levelId);
  const out = level ? { bake: bakeLevel(level, GAME_CONTENT), missions: missionsFromLevel(level), track: timeTrialTrack(level) } : null;
  levelCache.set(levelId, out);
  return out;
};

export interface TimeTrialRouterOptions {
  levels?: ReplayLevelLookup;
  /** Runs one client may submit a minute; each costs a full re-drive. */
  submitsPerMinute?: number;
  now?: () => number;
}

const ID_PART = /^[a-zA-Z0-9_-]{1,64}$/;
const RECORD_ID = /^[a-zA-Z0-9_.-]{1,200}$/;

/** One leaderboard row per driver name per mission: the name's own letters plus a hash, so names differing only in case or symbols stay apart. */
export function leaderboardEntryId(levelId: string, missionId: string, name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'driver';
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
  return `${levelId}.${missionId}.${slug}-${hash}`;
}

/**
 * Time trials and their leaderboards (roadmap 3.7):
 *
 * - `POST /api/time-trials` `{ name, run }`: the server drives the recorded
 *   run again (`replayRun`); a run that holds up is timed by that drive and
 *   kept, with its ghost, if it is the name's best on the mission.
 * - `GET /api/leaderboard/:levelId/:missionId`: the fastest rows.
 * - `GET /api/ghosts/:id`: a row's ghost, to race against.
 *
 * Mount it before the app's own JSON body parser: a long run is bigger than
 * that parser lets through.
 */
export function createTimeTrialRouter(storage: StorageController, options: TimeTrialRouterOptions = {}): Router {
  const router = express.Router();
  const levels = options.levels ?? contentReplayLevel;
  const now = options.now ?? Date.now;
  const limit = rateLimitWrites(options.submitsPerMinute ?? 6, now);

  router.post('/time-trials', limit, express.json({ limit: '2mb' }), async (req: Request, res: Response) => {
    const name = cleanDriverName(req.body?.name);
    const run = parseRunRecording(req.body?.run);
    if (!name || !run) {
      res.status(400).json({ ok: false, reason: 'Not a time trial run' } satisfies RunVerdictDTO);
      return;
    }
    const level = levels(run.levelId);
    if (!level) {
      res.status(400).json({ ok: false, reason: 'Unknown level' } satisfies RunVerdictDTO);
      return;
    }
    const result = replayRun(run, level);
    if (!result.ok) {
      res.status(422).json({ ok: false, reason: result.reason } satisfies RunVerdictDTO);
      return;
    }
    // A rebuilt layout keeps its records apart from the old one's.
    const track = level.track ?? run.levelId;
    try {
      const id = leaderboardEntryId(track, run.missionId, name);
      const previous = await storage.getLeaderboardEntry(id);
      const personalBest = !previous || result.timeMs < previous.timeMs;
      let entry = previous!;
      if (personalBest) {
        const createdAt = now();
        entry = {
          id,
          levelId: track,
          missionId: run.missionId,
          name,
          vehicleId: run.vehicleId,
          difficulty: run.difficulty,
          timeMs: result.timeMs,
          ghostId: `ghost.${id}`,
          createdAt,
        };
        const ghost: GhostRecordDTO = {
          id: entry.ghostId,
          name,
          vehicleId: run.vehicleId,
          timeMs: result.timeMs,
          track: result.track,
          createdAt,
        };
        await storage.saveTimeTrial(entry, ghost);
      }
      const board = await storage.listLeaderboard(track, run.missionId, Number.MAX_SAFE_INTEGER);
      const rank = board.findIndex((r) => r.id === id) + 1;
      res.json({ ok: true, timeMs: result.timeMs, rank, personalBest, entry } satisfies RunVerdictDTO);
    } catch (err) {
      res.status(500).json({ ok: false, reason: err instanceof Error ? err.message : 'Could not save the run' });
    }
  });

  router.get('/leaderboard/:levelId/:missionId', async (req: Request, res: Response) => {
    const { levelId, missionId } = req.params;
    if (!ID_PART.test(levelId) || !ID_PART.test(missionId)) {
      res.status(400).json({ error: 'Invalid level or mission id' });
      return;
    }
    try {
      res.json({ entries: await storage.listLeaderboard(levels(levelId)?.track ?? levelId, missionId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not list the leaderboard' });
    }
  });

  router.get('/ghosts/:id', async (req: Request, res: Response) => {
    const { id } = req.params;
    if (!RECORD_ID.test(id)) {
      res.status(400).json({ error: 'Invalid ghost id' });
      return;
    }
    try {
      const ghost = await storage.getGhost(id);
      if (!ghost) {
        res.status(404).json({ ghost: null });
        return;
      }
      res.json({ ghost });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not load the ghost' });
    }
  });

  return router;
}
