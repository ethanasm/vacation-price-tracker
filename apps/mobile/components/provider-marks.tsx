import React from 'react';
import Svg, { Path } from 'react-native-svg';
import type { SignInProvider } from '@/lib/auth';
import { APPLE_LOGO } from '@/lib/brand/apple-logo';
import { GOOGLE_G } from '@/lib/brand/google-g';

interface MarkProps {
  size?: number;
  color?: string;
}

/** Google's 4-color "G", drawn from four quarter-arc paths. */
function GoogleMark({ size = 18 }: MarkProps): React.JSX.Element {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48">
      <Path
        fill={GOOGLE_G.blue}
        d="M47.5 24.5c0-1.6-.14-3.16-.41-4.66H24v9.42h13.2c-.57 3.06-2.3 5.66-4.9 7.4v6.14h7.92C44.86 38.6 47.5 32.1 47.5 24.5z"
      />
      <Path
        fill={GOOGLE_G.green}
        d="M24 48c6.6 0 12.14-2.18 16.18-5.92l-7.92-6.14c-2.2 1.48-5.02 2.36-8.26 2.36-6.36 0-11.74-4.3-13.66-10.08H2.16v6.34C6.18 42.62 14.42 48 24 48z"
      />
      <Path
        fill={GOOGLE_G.yellow}
        d="M10.34 28.22c-.5-1.48-.78-3.06-.78-4.72s.28-3.24.78-4.72v-6.34H2.16A23.96 23.96 0 0 0 0 23.5c0 3.86.92 7.52 2.16 10.86l8.18-6.14z"
      />
      <Path
        fill={GOOGLE_G.red}
        d="M24 9.5c3.6 0 6.82 1.24 9.36 3.66l7.02-7.02C36.14 2.16 30.6 0 24 0 14.42 0 6.18 5.38 2.16 13.5l8.18 6.34C12.26 13.8 17.64 9.5 24 9.5z"
      />
    </Svg>
  );
}

function AppleMark({ size = 18, color }: MarkProps): React.JSX.Element {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path fill={color} d={APPLE_LOGO} />
    </Svg>
  );
}

/** The mark that goes on a provider's button, as a Button `icon`. */
export const PROVIDER_MARKS = { google: GoogleMark, apple: AppleMark } satisfies Record<
  SignInProvider,
  React.ComponentType<MarkProps>
>;

export const PROVIDER_NAMES: Record<SignInProvider, string> = { google: 'Google', apple: 'Apple' };
