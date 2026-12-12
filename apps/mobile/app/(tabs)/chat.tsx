import React from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import { MessageCircle, Send } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useApiClient } from '@/lib/api/provider';
import { parseSseChunk, initSseState, type SseState } from '@/lib/chat-stream';
import { ChatBubble } from '@/components/aurora/chat-bubble';
import { QuickReplyChips } from '@/components/aurora/quick-reply-chips';
import { SettingsCog } from '@/components/aurora/settings-cog';
import { SignBand } from '@/components/aurora/sign-band';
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

const QUICK_REPLIES = ['Track a new trip', 'Cheapest week to Maui?', 'Show my alerts'];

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
    const newChips = state.toolCalls
      .slice(toolCount.current)
      .map<Message>((name) => ({ id: nextId(), role: 'tool', toolName: name }));
    toolCount.current = state.toolCalls.length;
    if (idx >= 0) next.splice(idx, 0, ...newChips);
    else next.push(...newChips);
  }
  return next;
}

export default function ChatScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const gutter = PAGE_GUTTER[widthClass];
  const glass = useGlassEnabled();
  const api = useApiClient();

  const [messages, setMessages] = React.useState<Message[]>([]);
  const [input, setInput] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const scrollRef = React.useRef<ScrollView>(null);
  const threadIdRef = React.useRef<string | undefined>(undefined);

  React.useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [messages]);

  const send = React.useCallback(
    async (raw: string) => {
      const message = raw.trim();
      if (!message || busy) return;
      setInput('');
      setBusy(true);

      const userId = nextId();
      const assistantId = nextId();
      setMessages((prev) => [
        ...prev,
        { id: userId, role: 'user', text: message },
        { id: assistantId, role: 'assistant', text: '' },
      ]);

      const toolCount = { current: 0 };
      let state = initSseState();
      const ingest = (chunk: string): void => {
        state = parseSseChunk(state, chunk);
        setMessages((prev) => applyState(prev, assistantId, state, toolCount));
      };

      try {
        const res = await api.sendChatMessage({ message, thread_id: threadIdRef.current });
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
        // Persist the backend conversation id so the next turn threads into the
        // same server-side conversation (multi-turn context).
        if (state.threadId) threadIdRef.current = state.threadId;
        if (!state.text && state.toolCalls.length === 0) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, text: 'Sorry, I could not generate a reply just now.', failed: true }
                : m,
            ),
          );
        }
      } catch {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  text: 'Something went wrong reaching the assistant. Please try again.',
                  failed: true,
                }
              : m,
          ),
        );
      } finally {
        setBusy(false);
      }
    },
    [api, busy],
  );

  const empty = messages.length === 0;
  const sendDisabled = busy || input.trim().length === 0;

  return (
    <View style={[styles.fill, { backgroundColor: c.bg }]}>
      <SignBand title="Assistant" subtitle="Powered by Groq" actions={<SettingsCog />} />

      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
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
                  Ask about flights, hotels, or your tracked trips.
                </Text>
                <QuickReplyChips options={QUICK_REPLIES} onPick={send} />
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
              </View>
            )}
          </View>
        </ScrollView>

        <View style={[styles.inputBar, { backgroundColor: c.bg, paddingHorizontal: gutter }]}>
          {/* iOS 26 Liquid Glass behind the composer, over bg like the tab bar; solid bg elsewhere. */}
          {glass ? <GlassSurface style={StyleSheet.absoluteFill} pointerEvents="none" /> : null}
          <View style={[styles.column, styles.inputRow]}>
            <TextInput
              testID="chat-input"
              accessibilityLabel="Ask anything"
              placeholder="Ask anything…"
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
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  thread: { paddingVertical: 16, flexGrow: 1 },
  column: { width: '100%', maxWidth: 760, alignSelf: 'center' },
  messages: { gap: 10 },
  emptyState: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 8 },
  inputBar: { paddingTop: 10, paddingBottom: 10 },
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
