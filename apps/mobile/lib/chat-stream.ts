/**
 * Pure SSE parser for the `/v1/chat/messages` stream.
 *
 * The API streams `text/event-stream` where each event is a single
 * `data: <json>\n\n` line. The JSON is a serialized `ChatChunk`
 * (apps/api/app/schemas/chat.py):
 *   - text:       {"type":"content","content":"…","thread_id":"…"}
 *   - tool call:  {"type":"tool_call","tool_call":{"id","name","arguments"}}
 *   - tool result:{"type":"tool_result","tool_result":{"tool_call_id","name","result","success"}}
 *   - form:       {"type":"elicitation","elicitation":{"tool_call_id","tool_name","component","prefilled","missing_fields"}}
 *                 (a tool needs more details; the form's answer goes to
 *                 `/v1/chat/elicitation/{tool_call_id}`, which streams the same events)
 *   - terminal:   {"type":"done","thread_id":"…"}
 *   - error:      {"type":"error","error":"…","code":"daily_limit_reached","retry_after":3600}
 *                 (`code` and `retry_after` are null on ordinary errors)
 *
 * The backend stamps `thread_id` on the first content chunk and the terminal
 * done chunk; the parser captures it into `SseState.threadId` so the caller can
 * thread the next turn into the same server-side conversation.
 *
 * The parser is deliberately tolerant so it survives backend shape drift:
 *   - text deltas may arrive under `content` / `text` / `token` / `delta`;
 *   - tool-call names may be nested (`tool_call.name`) or top-level (`name`);
 *   - both a `{"type":"done"}` event and a bare `[DONE]` sentinel are terminal;
 *   - unknown event types and unparseable lines are ignored, never fatal.
 *
 * It is a pure reducer: `parseSseChunk(state, chunk) -> nextState`. The screen
 * feeds it decoded `ReadableStream` chunks (or a single `res.text()` body on
 * platforms without a streaming body) and re-renders from the returned state.
 */

export interface SseState {
  /** Bytes received but not yet terminated by a blank line. */
  buffer: string;
  /** Accumulated assistant text. */
  text: string;
  /** Tool-call names surfaced so far, in arrival order. */
  toolCalls: string[];
  /** True once the stream signals completion. */
  done: boolean;
  /**
   * Conversation/thread id surfaced by the backend (`thread_id` on the first
   * content chunk and the terminal `done` chunk). Captured so the next turn can
   * be threaded into the same server-side conversation. `undefined` until seen.
   */
  threadId?: string;
  /**
   * The stream's `error` chunk, when one arrived (it ends the stream). Shaped
   * like the chunk so `errorFromChunk` (lib/limits) can read it: `code` is
   * `daily_limit_reached` when the daily assistant limit ran out mid-conversation.
   */
  error?: SseStreamError;
  /** The form the assistant asked for, when a tool needs more details. */
  form?: ChatFormRequest;
  /** The trip a successful `create_trip` made. */
  createdTripId?: string;
  /** The trip a successful `delete_trip` deleted. */
  deletedTripId?: string;
  /** The refresh-status id of a price check the assistant started. */
  priceCheckId?: string;
}

/** An `elicitation` chunk: which tool call to answer, and what the user already said. */
export interface ChatFormRequest {
  toolCallId: string;
  toolName: string;
  component: string;
  prefilled: Record<string, unknown>;
}

export interface SseStreamError {
  error: string;
  code: string | null;
  /** Seconds until the limit resets; null on ordinary errors. */
  retry_after: number | null;
}

/** A fresh, empty parser state. */
export function initSseState(): SseState {
  return { buffer: '', text: '', toolCalls: [], done: false, threadId: undefined };
}

type ChunkPayload = {
  type?: string;
  content?: unknown;
  text?: unknown;
  token?: unknown;
  delta?: unknown;
  name?: unknown;
  tool_call?: { name?: unknown } | null;
  thread_id?: unknown;
  error?: unknown;
  code?: unknown;
  retry_after?: unknown;
  elicitation?: { tool_call_id?: unknown; tool_name?: unknown; component?: unknown; prefilled?: unknown } | null;
  tool_result?: { name?: unknown; result?: unknown; success?: unknown } | null;
};

function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function asText(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * Fold one raw stream chunk into the parser state, returning a new state.
 *
 * Appends `chunk` to the buffer, splits on the SSE event terminator (`\n\n`),
 * keeps any trailing partial event in the buffer, and applies each complete
 * `data:` event to the accumulators.
 */
export function parseSseChunk(state: SseState, chunk: string): SseState {
  const buffer = state.buffer + chunk;
  const parts = buffer.split('\n\n');
  // The last element is an incomplete event (or '' if the chunk ended on a
  // terminator) — keep it buffered until its terminator arrives.
  const nextBuffer = parts.pop() ?? '';

  let { text, done, threadId, error, form, createdTripId, deletedTripId, priceCheckId } = state;
  const toolCalls = [...state.toolCalls];

  for (const rawEvent of parts) {
    // An SSE event may span multiple `data:` lines; concatenate their payloads.
    const data = rawEvent
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trim())
      .join('');

    if (!data) continue;
    if (data === '[DONE]') {
      done = true;
      continue;
    }

    let payload: ChunkPayload;
    try {
      payload = JSON.parse(data) as ChunkPayload;
    } catch {
      continue; // ignore malformed JSON
    }

    // The backend stamps the conversation id on the first content chunk and
    // the terminal done chunk; keep the latest non-empty value.
    const tid = asText(payload.thread_id);
    if (tid) threadId = tid;

    if (payload.type === 'done') {
      done = true;
      continue;
    }

    // An error chunk ends the stream; keep its code so the screen can tell the
    // daily assistant limit from an ordinary failure.
    if (payload.type === 'error') {
      error = {
        error: asText(payload.error),
        code: asText(payload.code) || null,
        retry_after: typeof payload.retry_after === 'number' ? payload.retry_after : null,
      };
      done = true;
      continue;
    }

    if (payload.type === 'elicitation') {
      const toolCallId = asText(payload.elicitation?.tool_call_id);
      const toolName = asText(payload.elicitation?.tool_name);
      if (toolCallId && toolName) {
        form = {
          toolCallId,
          toolName,
          component: asText(payload.elicitation?.component),
          prefilled: asRecord(payload.elicitation?.prefilled),
        };
      }
      continue;
    }

    if (payload.type === 'tool_result') {
      const result = payload.tool_result;
      if (result?.name === 'create_trip' && result.success === true) {
        createdTripId = asText(asRecord(result.result).trip_id) || createdTripId;
      }
      if (result?.name === 'delete_trip' && result.success === true) {
        deletedTripId = asText(asRecord(result.result).trip_id) || deletedTripId;
      }
      if (result?.name === 'refresh_trip_prices' && result.success === true) {
        const checked = asText(asRecord(result.result).trip_id);
        if (checked) priceCheckId = `price-check-${checked}`;
      }
      if (result?.name === 'refresh_all_trip_prices' && result.success === true) {
        priceCheckId = asText(asRecord(result.result).workflow_id) || priceCheckId;
      }
      continue;
    }

    // Text delta — accept whichever field the backend used.
    const delta =
      asText(payload.content) || asText(payload.text) || asText(payload.token) || asText(payload.delta);
    if (delta) text += delta;

    if (payload.type === 'tool_call') {
      const name = asText(payload.tool_call?.name) || asText(payload.name);
      if (name) toolCalls.push(name);
    }
  }

  return { buffer: nextBuffer, text, toolCalls, done, threadId, error, form, createdTripId, deletedTripId, priceCheckId };
}
