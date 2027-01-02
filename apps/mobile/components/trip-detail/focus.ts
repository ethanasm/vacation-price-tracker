import React from 'react';
import { AccessibilityInfo, Platform, type View } from 'react-native';

export type Node = React.ComponentRef<typeof View>;

/** A ref for the control named `id`, so a screen reader can be sent back to it. */
export type FocusTarget = (id: string) => (node: Node | null) => void;

/** How long a modal takes to fade out, with some to spare: iOS drops another one shown before that. */
export const MODAL_CLOSE_MS = Platform.OS === 'ios' ? 500 : 0;

/** Remembers the page's controls by name, and moves a screen reader to one once a modal has gone. */
export function useFocusTargets(): { focus: FocusTarget; returnTo: (id: string) => void } {
  const nodes = React.useRef(new Map<string, Node>());
  const focus = React.useCallback<FocusTarget>(
    (id) => (node) => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
    },
    [],
  );
  const returnTo = React.useCallback((id: string) => {
    setTimeout(() => focusNode(nodes.current.get(id)), MODAL_CLOSE_MS);
  }, []);
  return { focus, returnTo };
}

/** Moves a screen reader to `node`. The browser build has no such thing. */
export function focusNode(node: Node | null | undefined): void {
  if (node && Platform.OS !== 'web') AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
}
