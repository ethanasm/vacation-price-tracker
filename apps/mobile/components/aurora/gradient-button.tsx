import React from 'react';
import { Button } from './button';

/**
 * alias: remove in P6 — the Aurora gradient button is now the flat Wayfinding
 * `Button`. Kept so existing call sites compile unchanged; its old props map
 * straight across (primary → primary, secondary → secondary).
 */
export function GradientButton({
  label,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  testID,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  loading?: boolean;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}): React.JSX.Element {
  return (
    <Button
      label={label}
      onPress={onPress}
      variant={variant}
      loading={loading}
      disabled={disabled}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
    />
  );
}
