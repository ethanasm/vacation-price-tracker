import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Wrench } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { toolLabel } from '@/lib/tool-labels';
import { ChatMarkdown } from './chat-markdown';

export type ChatRole = 'user' | 'assistant' | 'tool';

/**
 * A single chat message (wf.css `.msg`, `.tool`): flat panels, no tails.
 *
 * - `user`     — `primary` fill with `onPrimary` text (600), right-aligned.
 * - `assistant`— `surface` panel, ink text drawn from Markdown, left-aligned. Carries the canonical
 *                `assistant-message` testID (E2E contract) so Maestro can wait on
 *                the streamed reply. `failed` outlines it 2px in `stop`
 *                (`.msg.bad`); the words stay the same.
 * - `tool`     — an outlined chip with a `go` wrench glyph and what the
 *                assistant is doing in plain words, left-aligned. Not interactive.
 */
export function ChatBubble({
  role,
  text,
  toolName,
  failed = false,
}: {
  role: ChatRole;
  text?: string;
  toolName?: string;
  failed?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;

  if (role === 'tool') {
    return (
      <View style={[styles.row, styles.left]}>
        <View style={[styles.tool, { borderColor: c.soft, borderRadius: tokens.radius.control }]}>
          <Wrench size={16} color={c.go} strokeWidth={2.5} />
          <Text
            style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 13.5, flexShrink: 1 }}
          >
            {toolLabel(toolName)}
          </Text>
        </View>
      </View>
    );
  }

  const isUser = role === 'user';
  return (
    <View style={[styles.row, isUser ? styles.right : styles.left]}>
      <View
        testID={isUser ? undefined : 'assistant-message'}
        accessibilityLabel={isUser ? undefined : 'Assistant message'}
        style={[
          styles.bubble,
          { borderRadius: tokens.radius.panel },
          isUser
            ? { backgroundColor: c.primary }
            : {
                backgroundColor: c.surface,
                borderWidth: failed ? 2 : 0,
                borderColor: c.stop,
              },
        ]}
      >
        {isUser ? (
          <Text style={{ color: c.onPrimary, fontFamily: tokens.font[600], fontSize: 14.5, lineHeight: 21 }}>
            {text ?? ''}
          </Text>
        ) : (
          <ChatMarkdown text={text ?? ''} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { width: '100%', flexDirection: 'row' },
  left: { justifyContent: 'flex-start' },
  right: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '88%', paddingHorizontal: 14, paddingVertical: 10 },
  tool: {
    maxWidth: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderWidth: 2,
  },
});
