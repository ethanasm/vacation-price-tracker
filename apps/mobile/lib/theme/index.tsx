/**
 * Theme provider + hooks. The provider reads the OS colour scheme once
 * (react-native `useColorScheme()`; null/undefined → light) and hands
 * `{ tokens, scheme }`; `useTheme()` adds the live `widthClass`. `useThemedStyles` builds a StyleSheet
 * from the current scheme's tokens and rebuilds when the scheme flips. Kept
 * thin on purpose — the scheme→tokens logic is the pure `themeFor` helper.
 */
import React from 'react';
import { StyleSheet, useColorScheme, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';
import { useWidthClass, type WidthClass } from '../layout/width-class';
import { resolveScheme, tokensFor, type ColorScheme, type Tokens } from './tokens';

export {
  lightTokens,
  darkTokens,
  displayLineHeight,
  formatUsd,
  resolveScheme,
  tokensFor,
  type ColorScheme,
  type Tokens,
} from './tokens';

/** What the provider carries: width class is layered on in `useTheme()`. */
export interface SchemeValue {
  tokens: Tokens;
  scheme: ColorScheme;
}

export interface ThemeValue extends SchemeValue {
  widthClass: WidthClass;
}

const LIGHT_THEME: SchemeValue = Object.freeze({ tokens: tokensFor('light'), scheme: 'light' });
const DARK_THEME: SchemeValue = Object.freeze({ tokens: tokensFor('dark'), scheme: 'dark' });

/** Pure: the theme value for a raw `useColorScheme()` result. Stable identity per scheme. */
export function themeFor(raw: string | null | undefined): SchemeValue {
  return resolveScheme(raw) === 'dark' ? DARK_THEME : LIGHT_THEME;
}

const ThemeContext = React.createContext<SchemeValue>(LIGHT_THEME);

export function ThemeProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const value = themeFor(useColorScheme());
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  const { tokens, scheme } = React.useContext(ThemeContext);
  const widthClass = useWidthClass();
  return React.useMemo(() => ({ tokens, scheme, widthClass }), [tokens, scheme, widthClass]);
}

/**
 * Build a memoised StyleSheet from the current scheme's tokens. Usage:
 *   const styles = useThemedStyles((t) => ({ card: { backgroundColor: t.color.surface } }));
 * The sheet is rebuilt only when the tokens change (scheme flip), so an inline
 * factory is fine — but it must derive styles from `t` alone, not from props.
 */
export function useThemedStyles<T extends { [K in keyof T]: ViewStyle | TextStyle | ImageStyle }>(
  factory: (t: Tokens) => T,
): T {
  const { tokens } = useTheme();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on tokens only; see above
  return React.useMemo(() => StyleSheet.create(factory(tokens)), [tokens]);
}
