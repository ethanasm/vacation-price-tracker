import React from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  ActivityIndicator,
  type ScrollViewInstance,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Send } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { toolLabel } from '@/lib/tool-labels';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { AI_PERMISSION_NEEDED, AI_TURNED_OFF_CODE } from '@/lib/ai-sharing';
import { isProblem } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import type { TripCreate } from '@/lib/api/client';
import { pollRefreshStatus } from '@/lib/api/trip-refresh';
import { parseSseChunk, initSseState, type ChatFormRequest, type SseState } from '@/lib/chat-stream';
import { TRIP_FORM_COMPONENT, refilledForm, setChatTripForm } from '@/lib/chat-trip-form';
import { TRIP_QUESTIONS, changesTrip } from '@/lib/trip-chat';
import { invalidateTrip, invalidateTripLists } from '@/lib/trip-queries';
import {
  dailyLimitFromError,
  errorFromChunk,
  formatDailyLimit,
  limitTimeout,
  limitTitle,
  unavailableDetail,
  type DailyLimit,
} from '@/lib/limits';
import { useAiSharing } from '@/components/use-ai-sharing';
import { useFeatures } from '@/components/use-features';
import { AiOptional } from './ai-consent';
import { AiPermission } from './ai-permission';
import { ChatBubble } from '@/components/aurora/chat-bubble';
import { QuickReplyChips } from '@/components/aurora/quick-reply-chips';
import { Button } from '@/components/aurora/button';
import { GlassSurface, useGlassEnabled } from '@/components/aurora/glass-surface';
import { Pictogram } from '@/components/aurora/pictogram';

interface Message {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text?: string;
  toolName?: string;
  /** The assistant bubble is one of the two failure messages. */
  failed?: boolean;
}

const QUICK_REPLIES = ['Track a new trip', 'Show my alerts'];

let messageSeq = 0;
function nextId(): string {
  messageSeq += 1;
  return `m${messageSeq}`;
}

/**
 * Apply a parser `SseState` onto the message list: keep the in-progress
 * assistant bubble's text in sync and append any newly-surfaced tool-call
 * chips. `assistantId` is the placeholder assistant bubble created on send.
 */
function applyState(
  messages: Message[],
  assistantId: string,
  state: SseState,
  toolCount: { current: number },
): Message[] {
  const next = messages.map((m) => (m.id === assistantId ? { ...m, text: state.text } : m));
  // Insert any new tool-call chips just before the streaming assistant bubble.
  if (state.toolCalls.length > toolCount.current) {
    const idx = next.findIndex((m) => m.id === assistantId);
    // One chip per kind of step: three trips looked up read as one.
    const said = new Set(state.toolCalls.slice(0, toolCount.current).map(toolLabel));
    const newChips = state.toolCalls
      .slice(toolCount.current)
      .filter((name) => !said.has(toolLabel(name)) && said.add(toolLabel(name)))
      .map<Message>((name) => ({ id: nextId(), role: 'tool', toolName: name }));
    toolCount.current = state.toolCalls.length;
    if (idx >= 0) next.splice(idx, 0, ...newChips);
    else next.push(...newChips);
  }
  return next;
}

interface AssistantProps {
  tripId?: string;
  question?: string;
  /** From useSheetTop, on a screen shown as a sheet. */
  sheetTop?: number;
  onTripDeleted?: () => void;
}

/** The assistant under a screen's own sign band. It asks before anything goes to the AI companies. */
export function Assistant(props: AssistantProps): React.JSX.Element {
  const { tokens } = useTheme();
  const { journeysV2, ready } = useFeatures();
  const { allowed, failed, reload, saving, answer } = useAiSharing();
  if (allowed === true) return <Conversation {...props} />;
  if (allowed !== undefined && (journeysV2 || !ready)) return <AiOptional asked={allowed === false} saving={saving} onAnswer={answer} />;
  if (allowed !== undefined) return <AiPermission refused={allowed === false} saving={saving} onAnswer={answer} />;
  return (
    <View style={[styles.fill, styles.emptyState]}>
      {failed ? (
        <>
          <Text style={{ color: tokens.color.muted, fontFamily: tokens.font[500], fontSize: 15, marginBottom: 16 }}>
            Couldn’t load the assistant.
          </Text>
          <Button label="Try again" variant="secondary" onPress={reload} testID="chat-retry" />
        </>
      ) : (
        <ActivityIndicator color={tokens.color.ink} testID="chat-loading" />
      )}
    </View>
  );
}

/**
 * The conversation and its composer.
 * With `tripId` it is about that trip (the API gives it the trip's prices and
 * verdict): it starts with the trip's questions, sends `question` at once, and
 * what it changes shows on the trip page.
 */
function Conversation({
  tripId,
  question,
  sheetTop = 0,
  onTripDeleted,
}: AssistantProps): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const gutter = PAGE_GUTTER[widthClass];
  const glass = useGlassEnabled();
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [messages, setMessages] = React.useState<Message[]>([]);
  const [input, setInput] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // The daily assistant limit: a notice above the composer, and sending off
  // until it resets. In memory only, so it also clears when the app restarts.
  const [dailyLimit, setDailyLimit] = React.useState<DailyLimit | null>(null);
  const scrollRef = React.useRef<ScrollViewInstance>(null);
  // The trip form the assistant is waiting on; the next message drops it.
  const [form, setForm] = React.useState<ChatFormRequest | null>(null);
  // A form that arrives while another tab is showing waits behind its button.
  const focusedRef = React.useRef(true);
  focusedRef.current = useIsFocused();
  const threadIdRef = React.useRef<string | undefined>(undefined);

  React.useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [messages]);

  React.useEffect(() => {
    if (!dailyLimit) return;
    const timer = setTimeout(() => setDailyLimit(null), limitTimeout(dailyLimit));
    return () => clearTimeout(timer);
  }, [dailyLimit]);

  /**
   * Streams one assistant reply into the bubble `assistantId`. `open` starts
   * the request; its refusals are shown in the thread like a broken stream.
   */
  const streamReply = React.useCallback(
    async (assistantId: string, open: () => Promise<Response>): Promise<SseState> => {
      setBusy(true);
      setMessages((prev) => [...prev, { id: assistantId, role: 'assistant', text: '' }]);

      const fail = (text: string): void =>
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, text, failed: true } : m)));
      const dropEmptyReply = (): void =>
        setMessages((prev) => prev.filter((m) => m.id !== assistantId || Boolean(m.text)));
      // The limit shows as its own notice, so an empty reply bubble goes away;
      // anything already streamed into it stays.
      const limitReached = (limit: DailyLimit): void => {
        setDailyLimit(limit);
        dropEmptyReply();
      };

      const toolCount = { current: 0 };
      let state = initSseState();
      const ingest = (chunk: string): void => {
        state = parseSseChunk(state, chunk);
        // Persist the backend conversation id so the next turn threads into the
        // same server-side conversation (multi-turn context).
        if (state.threadId) threadIdRef.current = state.threadId;
        setMessages((prev) => applyState(prev, assistantId, state, toolCount));
      };

      try {
        const res = await open();
        const body = res.body as ReadableStream<Uint8Array> | null;
        if (body && typeof body.getReader === 'function') {
          const reader = body.getReader();
          const decoder = new TextDecoder();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            ingest(decoder.decode(value, { stream: true }));
            if (state.done) break;
          }
        } else {
          // Platforms without a streaming body (web/test): read once.
          ingest(await res.text());
        }
        // An error chunk: the daily limit ran out mid-conversation (its own
        // notice), or an ordinary failure (the server's sentence, when nothing
        // else was said).
        const streamLimit = state.error ? dailyLimitFromError(errorFromChunk(state.error)) : null;
        if (state.error?.code === AI_TURNED_OFF_CODE) {
          // Turned off while this was being written: read the answer again, so this screen asks.
          void queryClient.invalidateQueries({ queryKey: ['me'] });
          dropEmptyReply();
        } else if (streamLimit) {
          limitReached(streamLimit);
        } else if (state.form && threadIdRef.current) {
          // The form is the reply.
          dropEmptyReply();
        } else if (!state.text && (state.form || state.toolCalls.length === 0)) {
          fail(state.error?.error || 'Sorry, I could not generate a reply just now.');
        }
      } catch (err) {
        // 429 daily-limit-reached before the stream starts gets the notice; a
        // switched-off assistant or unavailable metering (503) shows the
        // server's sentence; anything else the generic failure.
        const limit = dailyLimitFromError(err);
        if (isProblem(err, AI_PERMISSION_NEEDED)) {
          // Turned off somewhere else: read the answer again, so this screen asks.
          void queryClient.invalidateQueries({ queryKey: ['me'] });
          dropEmptyReply();
        } else if (limit) {
          limitReached(limit);
        } else {
          fail(unavailableDetail(err) ?? 'Something went wrong reaching the assistant. Please try again.');
        }
      } finally {
        setBusy(false);
      }
      return state;
    },
    [queryClient],
  );

  /**
   * Answers the assistant's form. Rejects when the server refused it, so the
   * form stays open with the reason; once taken, the reply streams in here.
   */
  const submitForm = React.useCallback(
    async (request: ChatFormRequest, trip: TripCreate): Promise<void> => {
      let res: Response;
      try {
        res = await api.submitChatForm(request.toolCallId, {
          thread_id: threadIdRef.current ?? '',
          tool_name: request.toolName,
          data: trip,
        });
      } catch (err) {
        const limit = dailyLimitFromError(err);
        if (limit) setDailyLimit(limit);
        // Turned off somewhere else: the chat behind the form asks again. The form keeps what was typed.
        if (isProblem(err, AI_PERMISSION_NEEDED)) void queryClient.invalidateQueries({ queryKey: ['me'] });
        throw err;
      }
      setForm(null);
      void streamReply(nextId(), async () => res).then((state) => {
        void invalidateTripLists(queryClient);
        // Fetch the first prices now, as web does. The trip exists either way.
        if (state.createdTripId) {
          api.refreshTrip(state.createdTripId).catch(() => undefined);
          return;
        }
        // Not created: offer the form the assistant asked for next, or the same
        // one as the user left it. Its button shows under the reply saying why.
        setForm(state.form?.component === TRIP_FORM_COMPONENT ? state.form : refilledForm(request, trip));
      });
    },
    [api, queryClient, streamReply],
  );

  const openForm = React.useCallback(
    (request: ChatFormRequest): void => {
      setChatTripForm({ prefilled: request.prefilled, submit: (trip) => submitForm(request, trip) });
      router.push('/trip/new?from=chat');
    },
    [router, submitForm],
  );

  const send = React.useCallback(
    async (raw: string) => {
      const message = raw.trim();
      if (!message || busy || dailyLimit) return;
      setInput('');
      setForm(null);
      setMessages((prev) => [...prev, { id: nextId(), role: 'user', text: message }]);

      const state = await streamReply(nextId(), () =>
        api.sendChatMessage({ message, thread_id: threadIdRef.current, ...(tripId ? { trip_id: tripId } : {}) }),
      );
      if (tripId && state.deletedTripId === tripId) {
        void invalidateTripLists(queryClient);
        onTripDeleted?.();
        return;
      }
      if (tripId && changesTrip(state.toolCalls)) void invalidateTrip(queryClient, tripId);
      if (tripId && state.priceCheckId) {
        // The tool only starts the check. This outlives the screen, so the trip
        // page is up to date even when the chat was closed first.
        void pollRefreshStatus(state.priceCheckId, { getStatus: (group) => api.getRefreshStatus(group) }).then(() =>
          invalidateTrip(queryClient, tripId),
        );
      }
      if (state.createdTripId) void invalidateTripLists(queryClient);
      // Without a conversation there is nothing to send the form to.
      if (state.form?.component === TRIP_FORM_COMPONENT && threadIdRef.current) {
        setForm(state.form);
        if (focusedRef.current) openForm(state.form);
      }
    },
    [api, busy, dailyLimit, onTripDeleted, openForm, queryClient, streamReply, tripId],
  );

  // The question whose button opened this, asked once.
  const askedRef = React.useRef(false);
  React.useEffect(() => {
    if (!question || askedRef.current) return;
    askedRef.current = true;
    void send(question);
  }, [question, send]);

  const empty = messages.length === 0;
  const sendDisabled = busy || dailyLimit !== null || input.trim().length === 0;

  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 8 + sheetTop : 0}
    >
      <ScrollView
        ref={scrollRef}
        style={styles.fill}
        contentContainerStyle={[styles.thread, { paddingHorizontal: gutter }]}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
      >
        <View style={styles.column}>
          {empty ? (
            <View style={styles.emptyState}>
              <Pictogram icon={MessageCircle} />
              <Text
                style={{
                  color: c.muted,
                  fontFamily: tokens.font[500],
                  fontSize: 15,
                  lineHeight: 21,
                  textAlign: 'center',
                  marginTop: 10,
                  marginBottom: 16,
                }}
              >
                {tripId ? 'Ask about this trip.' : 'Ask about flights, hotels, or your tracked trips.'}
              </Text>
              <QuickReplyChips options={tripId ? [...TRIP_QUESTIONS] : QUICK_REPLIES} onPick={send} />
            </View>
          ) : (
            <View style={styles.messages}>
              {messages.map((m) => (
                <ChatBubble
                  key={m.id}
                  role={m.role}
                  text={m.text}
                  toolName={m.toolName}
                  failed={m.failed}
                />
              ))}
              {form ? (
                // Closing the form leaves this way back to it.
                <View style={styles.formCard}>
                  <Button
                    testID="chat-open-trip-form"
                    label="Fill in trip details"
                    variant="secondary"
                    onPress={() => openForm(form)}
                  />
                </View>
              ) : null}
            </View>
          )}
        </View>
      </ScrollView>

      <View style={[styles.inputBar, { backgroundColor: c.bg, paddingHorizontal: gutter }]}>
        {/* iOS 26 Liquid Glass behind the composer, over bg like the tab bar; solid bg elsewhere. */}
        {glass ? <GlassSurface style={StyleSheet.absoluteFill} pointerEvents="none" /> : null}
        {dailyLimit ? (
          <View
            testID="chat-daily-limit"
            accessibilityRole="alert"
            style={[
              styles.column,
              styles.limitNotice,
              { backgroundColor: c.surface, borderColor: c.hold, borderRadius: tokens.radius.panel },
            ]}
          >
            <Text style={{ color: c.ink, fontFamily: tokens.font[800], fontSize: 14.5, lineHeight: 21 }}>
              {limitTitle(dailyLimit)}
            </Text>
            <Text style={{ color: c.ink, fontFamily: tokens.font[500], fontSize: 14.5, lineHeight: 21 }}>
              {formatDailyLimit(dailyLimit)}
            </Text>
          </View>
        ) : null}
        <View style={[styles.column, styles.inputRow]}>
          <TextInput
            testID="chat-input"
            accessibilityLabel={tripId ? 'Ask about this trip' : 'Ask anything'}
            placeholder={dailyLimit ? limitTitle(dailyLimit) : tripId ? 'Ask about this trip…' : 'Ask anything…'}
            editable={!dailyLimit}
            placeholderTextColor={c.muted}
            value={input}
            onChangeText={setInput}
            onSubmitEditing={() => send(input)}
            returnKeyType="send"
            multiline
            style={[
              styles.input,
              {
                backgroundColor: c.surface,
                borderColor: c.ink,
                borderRadius: tokens.radius.control,
                color: c.ink,
                fontFamily: tokens.font[500],
              },
            ]}
          />
          <Button
            testID="chat-send"
            label="Send"
            accessibilityLabel="Send message"
            icon={Send}
            onPress={() => send(input)}
            disabled={sendDisabled}
          />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  thread: { paddingVertical: 16, flexGrow: 1 },
  column: { width: '100%', maxWidth: 760, alignSelf: 'center' },
  messages: { gap: 10 },
  formCard: { alignSelf: 'flex-start' },
  emptyState: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 8 },
  inputBar: { paddingTop: 10, paddingBottom: 10 },
  limitNotice: { borderWidth: 2, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 10 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderWidth: 2,
    fontSize: 15,
  },
});
