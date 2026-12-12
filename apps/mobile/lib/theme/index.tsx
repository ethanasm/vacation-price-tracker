/**
 * Theme provider + hooks. The provider reads the OS colour scheme once
 * (react-native `useColorScheme()`; null/undefined → light) and hands
 * `{ tokens, scheme }` to `useTheme()`. `useThemedStyles` builds a StyleSheet
 * from the current scheme's tokens and rebuilds when the scheme flips. Kept
 * thin on purpose — the scheme→tokens logic is the pure `themeFor` helper.
 */
import React from 'react';
import { StyleSheet, useColorScheme } from 'react-native';
import { resolveScheme, tokensFor, type ColorScheme, type Tokens } from './tokens';

export {
  tokens,
  lightTokens,
  darkTokens,
  formatUsd,
  resolveScheme,
  tokensFor,
  type ColorScheme,
  type Tokens,
} from './tokens';

export interface ThemeValue {
  tokens: Tokens;
  scheme: ColorScheme;
}

const LIGHT_THEME: ThemeValue = Object.freeze({ tokens: tokensFor('light'), scheme: 'light' });
const DARK_THEME: ThemeValue = Object.freeze({ tokens: tokensFor('dark'), scheme: 'dark' });

/** Pure: the theme value for a raw `useColorScheme()` result. Stable identity per scheme. */
export function themeFor(raw: string | null | undefined): ThemeValue {
  return resolveScheme(raw) === 'dark' ? DARK_THEME : LIGHT_THEME;
}

const ThemeContext = React.createContext<ThemeValue>(LIGHT_THEME);

export function ThemeProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const value = themeFor(useColorScheme());
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  return React.useContext(ThemeContext);
}

/**
 * Build a memoised StyleSheet from the current scheme's tokens. Usage:
 *   const styles = useThemedStyles((t) => ({ card: { backgroundColor: t.color.surface } }));
 */
export function useThemedStyles<T extends StyleSheet.NamedStyles<T>>(
  factory: (t: Tokens) => T,
): T {
  const { tokens } = useTheme();
  return React.useMemo(() => StyleSheet.create(factory(tokens)), [factory, tokens]);
}
