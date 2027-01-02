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
  /** Null when there is none, or it ended. */
  draft: TripDraft | null;
  detail: Detail | null;
  /** Prices, or new ones, are on their way. */
  running: boolean;
  /** Reads it again. The screen asks each time it is opened or come back to. */
  reload: () => Promise<void>;
  /** A change the server answers with the trip as it then stands. */
  change: (
    save: () => Promise<Detail>,
    shown?: (detail: Detail) => Detail,
  ) => Promise<string | null>;
  recheck: () => Promise<string | null>;
  /** Saves the draft with another form. */
  revise: (form: DraftForm) => Promise<string | null>;
  /** It is known to have ended. */
  end: () => void;
}

/** The trip being reviewed, kept up to date while its prices are on their way. */
export function useDraft(): DraftState {
  const api = useApiClient();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [misses, setMisses] = useState(0);
  const [draft, setDraft] = useState<TripDraft | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  /** Counts the changes, so a read that started before one is dropped. */
  const turn = useRef(0);

  const read = useCallback(async () => {
    const mine = turn.current;
    const now = await api.drafts.current();
    const next = now ? await api.getTrip(now.trip_id) : null;
    if (mine !== turn.current) return;
    setDraft(now);
    // What was on screen stays for starting again when the draft has ended.
    if (next) setDetail(next);
    setMisses(0);
    setFailed(null);
  }, [api]);

  const reload = useCallback(async () => {
    setFailed(null);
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

  const change = useCallback(
    async (
      save: () => Promise<Detail>,
      shown?: (detail: Detail) => Detail,
    ): Promise<string | null> => {
      turn.current += 1;
      if (shown) setDetail((now) => now && shown(now));
      try {
        const next = await save();
        turn.current += 1;
        setDetail(next);
        return null;
      } catch (error) {
        // It may have been saved without its answer: show what the server has.
        turn.current += 1;
        await read().catch(() => setMisses((count) => count + 1));
        return problemText(error);
      }
    },
    [read],
  );

  const id = draft?.trip_id;
  const ask = useCallback(
    async (answer: (id: string) => Promise<TripDraft>) => {
      if (!id) return null;
      try {
        const next = await answer(id);
        turn.current += 1;
        setDraft(next);
        return null;
      } catch (error) {
        await read().catch(() => {});
        return problemText(error);
      }
    },
    [id, read],
  );
  const recheck = useCallback(() => ask(api.drafts.check), [api, ask]);
  const revise = useCallback(
    async (form: DraftForm) => {
      const wrong = await ask((draftId) => api.drafts.update(draftId, form));
      if (!wrong) await read().catch(() => setMisses((count) => count + 1));
      return wrong;
    },
    [api, ask, read],
  );

  const end = useCallback(() => {
    turn.current += 1;
    setDraft(null);
  }, []);

  return {
    ready,
    failed,
    offline: misses > 1,
    draft,
    detail,
    running,
    reload,
    change,
    recheck,
    revise,
    end,
  };
}
