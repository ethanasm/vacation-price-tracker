import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import {
  ArrowDown,
  ArrowUp,
  CalendarX,
  Check,
  CircleAlert,
  Clock,
  Pause,
  TrendingDown,
  type LucideIcon,
} from 'lucide-react-native';
import { useTheme, type Tokens } from '@/lib/theme';
import { useOnSign } from './sign-band';

/** The web Chip's kinds (apps/web `components/ui/chip.tsx`): verdict + status. */
export type ChipKind = 'low' | 'near' | 'above' | 'learn' | 'paused' | 'expired' | 'error' | 'stale' | 'done';

/** Aurora-era tones. alias: still accepted so existing callers keep working. */
export type ChipTone = 'active' | 'paused' | 'nonstop' | 'stop' | 'success' | 'layover';

/** A chip's look: solid status fill, or a 2px outline in the text colour. */
interface ChipLook {
  fg: string;
  bg: string;
  outline: boolean;
}

/** Colours per kind, as wf.css `.chip.*` / the web Chip draw them. */
export function chipLook(color: Tokens['color'], kind: ChipKind): ChipLook {
  switch (kind) {
    case 'low':
      return { fg: color.onStatus, bg: color.go, outline: false };
    case 'above':
      return { fg: color.onStatus, bg: color.hold, outline: false };
    case 'error':
      return { fg: color.onStatus, bg: color.stop, outline: false };
    case 'learn':
    case 'paused':
      return { fg: color.ink, bg: color.soft, outline: false };
    case 'near':
    case 'done':
      return { fg: color.go, bg: 'transparent', outline: true };
    default: // expired, stale
      return { fg: color.hold, bg: 'transparent', outline: true };
  }
}

/** The band's re-scoped neutrals (wf.css `.band`): light in both schemes. */
export function onSignColors(color: Tokens['color']): Tokens['color'] {
  return { ...color, ink: color.signInk, muted: color.signMuted, soft: color.signSoft };
}

/** Default words + glyph per kind. Colour never carries meaning alone. */
const KIND_CONTENT: Record<ChipKind, { words: string; icon: LucideIcon }> = {
  low: { words: 'Lowest yet', icon: ArrowDown },
  near: { words: 'Near its low', icon: TrendingDown },
  above: { words: 'Above usual', icon: ArrowUp },
  learn: { words: 'Still learning', icon: Clock },
  paused: { words: 'Paused', icon: Pause },
  expired: { words: 'Expired', icon: CalendarX },
  error: { words: 'Error', icon: CircleAlert },
  stale: { words: 'Stale', icon: Clock },
  done: { words: 'Bought', icon: Check },
};

/** Closest Wayfinding look for each old tone (see the P3-T4 report). */
const TONE_TO_KIND: Record<ChipTone, ChipKind> = {
  active: 'learn', // neutral: soft fill, ink text
  paused: 'paused', // same look as kind 'paused' (neutral soft)
  nonstop: 'done', // was success text: go outline
  stop: 'stale', // stops are hold in the spec
  success: 'done', // go outline (tool calls, bought)
  layover: 'stale', // was layover (orange) text: hold outline
};

export type StatusChipProps =
  | { kind: ChipKind; label?: string; tone?: never }
  | { tone: ChipTone; label: string; kind?: never };

/**
 * Wayfinding chip (radius chip, 26 min height, 12.5/800). `kind` is the web
 * parity API: words + glyph (`label` overrides the default words). `tone` +
 * `label` is the Aurora API, kept for existing callers: it maps onto the
 * nearest kind's colours and renders the label alone, without a glyph.
 *
 * On the sign band (inside `SignBand` / `OnSignProvider`) ink, muted and soft
 * become the sign pair (`signInk`, `signMuted`, `signSoft`) in both schemes,
 * as wf.css's `.band` re-scopes them: a dark-scheme soft chip would read as a
 * grey slab with light text on the yellow.
 */
export function StatusChip(props: StatusChipProps): React.JSX.Element {
  const { tokens } = useTheme();
  const onSign = useOnSign();
  const kind = props.kind ?? TONE_TO_KIND[props.tone as ChipTone];
  const look = chipLook(onSign ? onSignColors(tokens.color) : tokens.color, kind);
  const Icon = props.kind ? KIND_CONTENT[props.kind].icon : null;
  const words = props.label ?? KIND_CONTENT[kind].words;
  return (
    <View
      style={[
        styles.chip,
        { backgroundColor: look.bg, borderRadius: tokens.radius.chip },
        look.outline ? { borderWidth: 2, borderColor: look.fg } : null,
      ]}
    >
      {Icon ? <Icon size={14} color={look.fg} strokeWidth={3} /> : null}
      <Text
        style={{
          color: look.fg,
          fontFamily: tokens.font[tokens.type.chip.weight],
          fontSize: tokens.type.chip.fontSize,
        }}
      >
        {words}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 26,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    alignSelf: 'flex-start',
  },
});
