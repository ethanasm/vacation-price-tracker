/**
 * expo-glass-effect stub: Liquid Glass is unavailable under Node, so
 * GlassSurface takes its solid fallback. GlassView renders as rn-view.
 */

const React = require('react');

function GlassView(props) {
  const { children, ...rest } = props;
  return React.createElement('rn-view', rest, children);
}

module.exports = {
  __esModule: true,
  GlassView,
  isLiquidGlassAvailable: () => false,
};
