import { useCallback, useEffect, useRef, useState } from 'react';
import { problemText } from '@/components/compare/use-comparison';
import type { ApiClient } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { REVIEW_POLL_MS, type TripDraft } from '@/lib/new-trip';
import { type Detail, readReview } from '@/lib/review';
import { logClientEvent } from '@/lib/telemetry';

type DraftForm = Parameters<ApiClient['drafts']['update']>[1];

export interface DraftState {
  ready: boolean;
  /** Why there is nothing to show, in words. */
  failed: string | null;
  /** News stopped coming while prices are on their way. */
  offline: boolean;
  /** Null when there is none, or not any more. */
  draft: TripDraft | null;
  /** The one that was here ran out of time. Otherwise one that is gone was saved or discarded, maybe elsewhere. */
  expired: boolean;
  /** It is being read again, so what is shown may be from before an edit. */
  loading: boolean;
  detail: Detail | null;
  /** Prices, or new ones, are on their way. */
  running: boolean;
  /** Reads it again. The screen asks each time it is opened or come back to. */
  reload: () => Promise<void>;
  /** A change the server answers with the trip as it then stands. */
  change: (
    save: () => Promise<Detail>,
    shown?: (detail: Detail) => Detail,
    /** What it chooses for: a flight's leg, or null for the hotel. That lost pick has its answer then. */
    chosen?: string | null,
  ) => Promise<string | null>;
  /** The cheapest takes the place of what the edit let go. */
  useCheapest: () => Promise<string | null>;
  recheck: () => Promise<string | null>;
  /** Saves the draft with another form. */
  revise: (form: DraftForm) => Promise<string | null>;
  /** It is known to be gone. */
  end: (expired: boolean) => void;
}

/** The trip being reviewed, kept up to date while its prices are on their way. */
export function useDraft(): DraftState {
  const api = useApiClient();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [misses, setMisses] = useState(0);
  const [draft, setDraft] = useState<TripDraft | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [expired, setExpired] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Counts the changes and the reads: an answer older than the newest of them is dropped. */
  const turn = useRef(0);
  const ends = useRef<string | null>(null);
  /** Reloads under way. */
  const loads = useRef(0);

  const read = useCallback(async () => {
    turn.current += 1;
    const mine = turn.current;
    let now: TripDraft | null;
    let next: Detail | null;
    try {
      now = await api.drafts.current();
      next = now ? await api.getTrip(now.trip_id) : null;
    } catch (error) {
      if (mine !== turn.current) return;
      throw error;
    }
    if (mine !== turn.current) return;
    setDraft(now);
    if (now) ends.current = now.expires_at;
    setExpired(!now && ends.current !== null && Date.parse(ends.current) <= Date.now());
    // What was on screen stays for starting again when the draft has ended.
    if (next) setDetail(next);
    setMisses(0);
    setFailed(null);
  }, [api]);

  const reload = useCallback(async () => {
    setFailed(null);
    loads.current += 1;
    setLoading(true);
    try {
      await read();
    } catch (error) {
      setFailed(problemText(error));
      logClientEvent('draft.load.failed', {
        message: error instanceof Error ? error.message : 'Unknown error',
        level: 'warn',
        context: {
          status: error instanceof ApiError ? error.status : undefined,
        },
      });
    } finally {
      setReady(true);
      loads.current -= 1;
      setLoading(loads.current > 0);
    }
  }, [read]);

  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  const review = detail && readReview(detail);
  const running =
    draft !== null &&
    (draft.check === 'running' ||
      Boolean(review?.checking || review?.hotelChecking));
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(
      () => read().catch(() => setMisses((count) => count + 1)),
      REVIEW_POLL_MS * Math.min(misses + 1, 5),
    );
    return () => clearTimeout(timer);
  }, [running, draft, detail, misses, read]);

  const asked = draft?.dropped_picks?.length ?? 0;
  const change = useCallback(
    async (
      save: () => Promise<Detail>,
      shown?: (detail: Detail) => Detail,
      chosen?: string | null,
    ): Promise<string | null> => {
      turn.current += 1;
      if (shown) setDetail((now) => now && shown(now));
      try {
        const next = await save();
        turn.current += 1;
        setDetail(next);
        if (chosen !== undefined)
          setDraft(
            (now) =>
              now && {
                ...now,
                dropped_picks: now.dropped_picks?.filter(
                  ({ leg_id }) => leg_id !== chosen,
                ),
              },
          );
        // The reload it overtook knew more than this answer does. So does the draft, when the
        // flight came with another one that still needs an answer.
        if (loads.current > 0 || asked > 1)
          await read().catch(() => setMisses((count) => count + 1));
        return null;
      } catch (error) {
        // It may have been saved without its answer: show what the server has.
        turn.current += 1;
        await read().catch(() => setMisses((count) => count + 1));
        return problemText(error);
      }
    },
    [read, asked],
  );

  const id = draft?.trip_id;
  const ask = useCallback(
    async (answer: (id: string) => Promise<TripDraft>) => {
      if (!id) return null;
      try {
        const next = await answer(id);
        turn.current += 1;
        setDraft(next);
        if (loads.current > 0)
          await read().catch(() => setMisses((count) => count + 1));
        return null;
      } catch (error) {
        await read().catch(() => setMisses((count) => count + 1));
        return problemText(error);
      }
    },
    [id, read],
  );
  const recheck = useCallback(() => ask(api.drafts.check), [api, ask]);
  const useCheapest = useCallback(() => ask(api.drafts.useCheapest), [api, ask]);
  const revise = useCallback(
    async (form: DraftForm) => {
      const wrong = await ask((draftId) => api.drafts.update(draftId, form));
      if (!wrong) await read().catch(() => setMisses((count) => count + 1));
      return wrong;
    },
    [api, ask, read],
  );

  const end = useCallback((over: boolean) => {
    turn.current += 1;
    setExpired(over);
    setDraft(null);
  }, []);

  return {
    ready,
    failed,
    offline: misses > 1,
    draft,
    expired,
    loading,
    detail,
    running,
    reload,
    change,
    useCheapest,
    recheck,
    revise,
    end,
  };
}
