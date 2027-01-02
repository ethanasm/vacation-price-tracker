import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useFeatures } from '@/components/use-features';
import { useTheme } from '@/lib/theme';
import { Notice, Page, PageTitle } from './parts';

const LATE_MS = 8_000;

/**
 * What a screen shows until the server has said which design it gets, and while it loads. Never
 * the old design: it would only flash by. Web twin: components/trip-detail/page-wait.tsx.
 */
export function PageWait({ title, ...page }: { title?: string; home?: boolean; locked?: boolean }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { ready, failed, retry } = useFeatures();
  // A request can hang without failing.
  const [late, setLate] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Page testID="page-wait" {...page}>
      {title ? <PageTitle>{title}</PageTitle> : null}
      <View style={styles.body}>
        {failed || (late && !ready) ? (
          <Notice action={{ label: 'Try again', testID: 'page-wait-retry', onPress: retry }}>We couldn’t load this page.</Notice>
        ) : (
          <View accessible accessibilityLabel="Loading" accessibilityState={{ busy: true }}>
            {[0, 1, 2].map((row) => (
              <View key={row} style={[styles.row, { backgroundColor: c.surfaceAlt }]} />
            ))}
          </View>
        )}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { marginTop: 18 },
  row: { height: 76, marginBottom: 22 },
});
