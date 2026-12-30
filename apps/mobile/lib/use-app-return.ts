import React from 'react';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Someone who comes back to the app may have paid or cancelled meanwhile, on the
 * website or in Apple's settings: ask for the account and the plan again. Returns
 * the time of the last return, so dates on the screen don't go stale either.
 */
export function useFreshPlanOnReturn(): number {
  const queryClient = useQueryClient();
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const seen = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      setNow(Date.now());
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      void queryClient.invalidateQueries({ queryKey: ['plan'] });
    });
    return () => seen.remove();
  }, [queryClient]);
  return now;
}
