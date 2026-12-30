import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initSseState, parseSseChunk, type SseState } from '../chat-stream';

test('accumulates assistant text across chunks and surfaces tool-call events (real API shape)', () => {
  // The API streams ChatChunk JSON: text is {"type":"content","content":"…"},
  // tool calls are {"type":"tool_call","tool_call":{"name":"…"}}, and the
  // terminal marker is {"type":"done"}.
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"content","content":"Hel"}\n\n');
  state = parseSseChunk(
    state,
    'data: {"type":"content","content":"lo"}\n\ndata: {"type":"tool_call","tool_call":{"id":"1","name":"create_trip","arguments":"{}"}}\n\n',
  );
  assert.equal(state.text, 'Hello');
  assert.deepEqual(state.toolCalls, ['create_trip']);
  state = parseSseChunk(state, 'data: {"type":"done","thread_id":"abc"}\n\n');
  assert.equal(state.done, true);
  // The terminal done chunk carries the conversation id; capturing it lets the
  // next turn thread into the same server-side conversation.
  assert.equal(state.threadId, 'abc');
});

test('captures thread_id from the first content chunk (backend stamps it on first + last)', () => {
  // The backend includes thread_id on the very first content chunk, before the
  // done chunk arrives — the parser must surface it as soon as it is seen.
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(
    state,
    'data: {"type":"content","content":"Hi","thread_id":"conv-123"}\n\n',
  );
  assert.equal(state.text, 'Hi');
  assert.equal(state.threadId, 'conv-123');
  // A later chunk without thread_id must not clobber the captured id.
  state = parseSseChunk(state, 'data: {"type":"content","content":"!"}\n\n');
  assert.equal(state.threadId, 'conv-123');
});

test('keeps a partial trailing event in the buffer until its terminator arrives', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"content","content":"par');
  assert.equal(state.text, ''); // partial — not yet emitted
  state = parseSseChunk(state, 'tial"}\n\n');
  assert.equal(state.text, 'partial');
});

test('tolerates delta / token / text field naming for text deltas', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"text","delta":"a"}\n\n');
  state = parseSseChunk(state, 'data: {"type":"text","token":"b"}\n\n');
  state = parseSseChunk(state, 'data: {"type":"text","text":"c"}\n\n');
  assert.equal(state.text, 'abc');
});

test('treats a bare [DONE] sentinel as terminal', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: [DONE]\n\n');
  assert.equal(state.done, true);
});

test('accepts a top-level name on a tool_call event', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"tool_call","name":"search_flights"}\n\n');
  assert.deepEqual(state.toolCalls, ['search_flights']);
});

test('ignores unknown event types and malformed JSON without throwing', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"rate_limited","rate_limit":{"attempt":1}}\n\n');
  state = parseSseChunk(state, 'data: not-json\n\n');
  state = parseSseChunk(state, ': a comment line\n\n');
  state = parseSseChunk(state, 'data: {"type":"content","content":"ok"}\n\n');
  assert.equal(state.text, 'ok');
  assert.deepEqual(state.toolCalls, []);
  assert.equal(state.done, false);
});

test('captures a daily_limit_reached error chunk and ends the stream', () => {
  // Mid-conversation the API can run out of the user's daily assistant
  // allowance; the error chunk then carries a code and the seconds to reset.
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"content","content":"Looking"}\n\n');
  state = parseSseChunk(
    state,
    'data: {"type":"error","error":"You\'ve reached today\'s assistant limit.","code":"daily_limit_reached","retry_after":3600}\n\n',
  );
  assert.equal(state.done, true);
  assert.equal(state.text, 'Looking'); // the error sentence is not reply text
  assert.deepEqual(state.error, {
    error: "You've reached today's assistant limit.",
    code: 'daily_limit_reached',
    retry_after: 3600,
  });
});

test('an ordinary error chunk has a null code and retry_after', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"error","error":"Server error","code":null,"retry_after":null}\n\n');
  assert.equal(state.done, true);
  assert.deepEqual(state.error, { error: 'Server error', code: null, retry_after: null });
  // Later chunks keep the captured error.
  state = parseSseChunk(state, 'data: [DONE]\n\n');
  assert.equal(state.error?.error, 'Server error');
});

test('a stream without an error chunk leaves error unset', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"content","content":"Hi"}\n\ndata: {"type":"done"}\n\n');
  assert.equal(state.error, undefined);
});

test('surfaces the form a tool asks for', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(
    state,
    'data: {"type":"elicitation","content":null,"elicitation":{"tool_call_id":"call_1","tool_name":"create_trip","component":"create-trip-form","prefilled":{"destination_code":"HNL"},"missing_fields":["name"]}}\n\n',
  );
  assert.deepEqual(state.form, {
    toolCallId: 'call_1',
    toolName: 'create_trip',
    component: 'create-trip-form',
    prefilled: { destination_code: 'HNL' },
  });
  // The terminal chunk keeps it.
  state = parseSseChunk(state, 'data: {"type":"done","thread_id":"abc"}\n\n');
  assert.equal(state.form?.toolCallId, 'call_1');
});

test('ignores a form with no tool call to answer', () => {
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, 'data: {"type":"elicitation","elicitation":null}\n\n');
  state = parseSseChunk(state, 'data: {"type":"elicitation","elicitation":{"tool_name":"create_trip"}}\n\n');
  assert.equal(state.form, undefined);
});

test('reports the trip a successful create_trip made, and only that', () => {
  const result = (name: string, success: boolean, trip: string): string =>
    `data: {"type":"tool_result","tool_result":{"tool_call_id":"c","name":"${name}","result":{"trip_id":"${trip}"},"success":${success}}}\n\n`;
  let state: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  state = parseSseChunk(state, result('refresh_trip_prices', true, 't0'));
  state = parseSseChunk(state, result('create_trip', false, 't1'));
  assert.equal(state.createdTripId, undefined);
  state = parseSseChunk(state, result('create_trip', true, 't2'));
  assert.equal(state.createdTripId, 't2');
  assert.equal(state.text, '');
});

test('reports the price check a refresh tool started', () => {
  const ran = (name: string, result: object, success = true): string | undefined =>
    parseSseChunk(
      initSseState(),
      `data: ${JSON.stringify({ type: 'tool_result', tool_result: { tool_call_id: 'c', name, result, success } })}\n\n`,
    ).priceCheckId;
  assert.equal(ran('refresh_trip_prices', { trip_id: 't1' }), 'price-check-t1');
  assert.equal(ran('refresh_trip_prices', { trip_id: 't1' }, false), undefined);
  assert.equal(ran('refresh_trip_prices', {}), undefined);
  assert.equal(ran('refresh_all_trip_prices', { workflow_id: 'refresh-u1' }), 'refresh-u1');
  assert.equal(ran('refresh_all_trip_prices', {}), undefined);
});

test('reports the trip a successful delete_trip deleted, and only that', () => {
  const result = (success: boolean): string =>
    `data: {"type":"tool_result","tool_result":{"tool_call_id":"c","name":"delete_trip","result":{"trip_id":"t1"},"success":${success}}}\n\n`;
  const start: SseState = { buffer: '', text: '', toolCalls: [], done: false };
  assert.equal(parseSseChunk(start, result(false)).deletedTripId, undefined);
  assert.equal(parseSseChunk(start, result(true)).deletedTripId, 't1');
});
