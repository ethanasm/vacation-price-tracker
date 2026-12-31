import React from 'react';
import { Stack } from 'expo-router';
import { useTheme } from '@/lib/theme';

/** The sign-in screen is yellow edge to edge; the stack's own background matches it so transitions never flash. */
export default function AuthLayout(): React.JSX.Element {
  const { tokens } = useTheme();
  return <Stack screenOptions={{ headerShown: false, statusBarStyle: 'dark', contentStyle: { backgroundColor: tokens.color.sign } }} />;
}
