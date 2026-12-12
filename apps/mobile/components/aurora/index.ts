export { AuroraCard } from './aurora-card';
export { StatusChip, chipLook, type ChipKind, type ChipTone, type StatusChipProps } from './status-chip';
export { AirlineChip, AirlineChipPair } from './airline-chip';
export { HotelPhoto } from './hotel-photo';
export { Button, buttonColors, type ButtonVariant } from './button';
export { GradientButton } from './gradient-button';
export { SegmentedControl, type SegmentedOption } from './segmented-control';
export { PriceChart } from './price-chart';
export { ChartViewSwitch } from './chart-view-switch';
export { PairVerdictCard } from './pair-verdict-card';
export { Sparkline } from './sparkline';
export { TripInsightCard } from './trip-insight-card';
export { InsightsSection, type InsightsApi } from './insights-section';
export { SignBand, OnSignProvider, useOnSign, type SignBandProps } from './sign-band';
export { Pictogram, pictogramColors, type PictogramTone } from './pictogram';
// NOTE: settings-cog is deliberately NOT re-exported here — it imports
// expo-router, and this barrel is consumed by node-run component tests that
// stub react-native only. Import it directly from './settings-cog'.
