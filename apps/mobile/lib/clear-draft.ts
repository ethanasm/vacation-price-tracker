/** How long leaving waits for the server to drop the unfinished trip. One nobody finishes ends by itself. */
export const CLEAR_DRAFT_MS = 4000;

interface Drafts {
  current: () => Promise<{ trip_id: string } | null>;
  discard: (tripId: string) => Promise<unknown>;
}

/** Drops the unfinished trip before signing out. Best effort: it never fails, and never takes longer than that. */
export async function clearDraft(drafts: Drafts, limitMs = CLEAR_DRAFT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  const work = async () => {
    const draft = await drafts.current();
    if (draft) await drafts.discard(draft.trip_id);
  };
  await Promise.race([work().catch(() => undefined), late]);
  clearTimeout(timer);
}
