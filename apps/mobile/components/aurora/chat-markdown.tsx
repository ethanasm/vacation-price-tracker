import React from 'react';
import { Linking, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { parseMarkdown, type MarkdownBlock, type MarkdownSpan } from '@/lib/chat-markdown';
import { useTheme } from '@/lib/theme';

/** An assistant reply's Markdown, in the chat bubble's type (web: `ReactMarkdown`). */
export function ChatMarkdown({ text }: { text: string }): React.JSX.Element {
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return (
    <View style={styles.blocks}>
      {blocks.map((block, i) => (
        // Blocks only ever grow at the end while a reply streams in.
        <Block key={i} block={block} />
      ))}
    </View>
  );
}

const plain = (spans: MarkdownSpan[]): string => spans.map((span) => span.text).join('');

type Tokens = ReturnType<typeof useTheme>['tokens'];

function drawSpans(spans: MarkdownSpan[], tokens: Tokens): React.ReactNode[] {
  return spans.map((span, i) => {
    const { href } = span;
    if (!span.bold && !span.italic && !span.code && !href) return span.text;
    return (
      <Text
        key={i}
        accessibilityRole={href ? 'link' : undefined}
        onPress={href ? () => void Linking.openURL(href).catch(() => undefined) : undefined}
        style={[
          span.bold && { fontFamily: tokens.font[800] },
          // iOS doesn't slant an upright font, so italics are a font of their own.
          span.italic && { fontFamily: span.bold ? 'Overpass_800ExtraBold_Italic' : 'Overpass_500Medium_Italic' },
          span.code && { backgroundColor: tokens.color.soft },
          href ? { color: tokens.color.blue, textDecorationLine: 'underline' } : null,
        ]}
      >
        {span.text}
      </Text>
    );
  });
}

function Block({ block }: { block: MarkdownBlock }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const body: TextStyle = { color: c.ink, fontFamily: tokens.font[500], fontSize: 14.5, lineHeight: 21 };

  switch (block.type) {
    case 'heading':
      return (
        <Text accessibilityRole="header" style={[body, { fontFamily: tokens.font[800], fontSize: 16 }]}>
          {drawSpans(block.spans, tokens)}
        </Text>
      );
    case 'item':
      return (
        <View style={[styles.item, { marginLeft: block.depth * 14 }]}>
          <Text style={body}>{block.marker}</Text>
          <Text style={[body, styles.itemText]}>
            {drawSpans(block.spans, tokens)}
          </Text>
        </View>
      );
    case 'code':
      return <Text style={[body, styles.code, { backgroundColor: c.soft }]}>{block.text}</Text>;
    case 'table':
      // Drawn by column, so each is as wide as its widest cell. Cells keep to
      // one line, which keeps rows level; a wide table scrolls sideways.
      return (
        <ScrollView horizontal testID="chat-table" style={styles.table}>
          {block.header.map((title, column) => (
            <View key={column}>
              {[title, ...block.rows.map((row) => row[column])].map((cell, row) => (
                <Text
                  key={row}
                  numberOfLines={1}
                  // Read column by column, a cell needs its row and column named.
                  accessibilityLabel={
                    row > 0 && column > 0
                      ? `${plain(block.rows[row - 1][0])}, ${plain(title)}: ${plain(cell)}`
                      : undefined
                  }
                  style={[
                    body,
                    styles.cell,
                    { borderColor: c.soft, textAlign: block.align[column] },
                    row === 0 && { fontFamily: tokens.font[800], borderBottomWidth: 2 },
                  ]}
                >
                  {drawSpans(cell, tokens)}
                </Text>
              ))}
            </View>
          ))}
        </ScrollView>
      );
    default:
      return (
        <Text style={body}>
          {drawSpans(block.spans, tokens)}
        </Text>
      );
  }
}

const styles = StyleSheet.create({
  blocks: { gap: 6 },
  item: { flexDirection: 'row', gap: 8 },
  itemText: { flexShrink: 1 },
  code: { paddingHorizontal: 8, paddingVertical: 6 },
  table: { flexGrow: 0 },
  cell: { paddingRight: 16, paddingVertical: 4, borderBottomWidth: 1 },
});
