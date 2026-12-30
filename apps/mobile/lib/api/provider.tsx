/**
 * Creates the REST client once and binds its getToken/refresh to useAuth().
 * `getToken` is stable and always current; `refresh` goes through a ref. P3 screens
 * call useApiClient().listTrips() etc.
 */
import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { API_URL } from '@/lib/env';
import { useAuth } from '@/lib/auth';
import { configureTelemetry } from '@/lib/telemetry';
import { createApiClient, type ApiClient, type CurrentUser } from './client';

const ApiClientContext = React.createContext<ApiClient | null>(null);

export function ApiClientProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { getToken, refresh } = useAuth();
  const queryClient = useQueryClient();
  const refreshRef = React.useRef(refresh);
  React.useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  const [client] = React.useState<ApiClient>(() => {
    // Bind telemetry to the same session so relayed events carry the user.
    configureTelemetry({ getToken });
    return createApiClient({
      baseUrl: API_URL,
      getToken,
      refresh: () => refreshRef.current(),
      // The gate in app/_layout.tsx follows this and shows the subscribe screen.
      onLocked: () => {
        const known = queryClient.setQueryData<CurrentUser>(['me'], (current) =>
          current ? { ...current, locked: true } : current,
        );
        // Not loaded yet, after a start without a connection: ask now.
        if (!known) void queryClient.invalidateQueries({ queryKey: ['me'] });
      },
    });
  });

  return <ApiClientContext.Provider value={client}>{children}</ApiClientContext.Provider>;
}

export function useApiClient(): ApiClient {
  const client = React.useContext(ApiClientContext);
  if (!client) throw new Error('useApiClient must be used within ApiClientProvider');
  return client;
}
