import type { ModalProps } from 'react-native';

/**
 * Orientations a bottom-sheet `Modal` may present in. React Native defaults a
 * Modal to portrait-only on iPhone, which would rotate a landscape app back to
 * portrait whenever a sheet opens (the app supports rotation since P3).
 */
export const SHEET_ORIENTATIONS: ModalProps['supportedOrientations'] = [
  'portrait',
  'landscape-left',
  'landscape-right',
];
