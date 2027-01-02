import React from 'react';
import { Image } from 'react-native';

/** Decorative beside the product name. Keep flight controls on the plane glyph. */
export function AppIcon({ size }: { size: number }): React.JSX.Element {
  return (
    <Image
      accessible={false}
      source={require('../assets/brand.png')}
      style={{ width: size, height: size }}
    />
  );
}
