"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AI_PERMISSION_EVENT, type User, api, AuthError, LOCKED_EVENT } from "../lib/api";

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  logout: () => Promise<void>;
  /** Asks who is signed in. False when nobody answered, which changes nothing. */
  refreshUser: () => Promise<boolean>;
  /** Saves whether AI companies may receive this user's messages and trips. Rejects when it isn't saved. */
  setAiSharing: (allowed: boolean) => Promise<void>;
  /** Known to be locked before the account itself has loaded. */
  lockedEarly: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: Readonly<AuthProviderProps>) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [lockedEarly, setLockedEarly] = useState(false);

  const fetchUser = useCallback(async () => {
    try {
      const userData = await api.auth.me();
      setUser(userData);
      return true;
    } catch (error) {
      if (error instanceof AuthError) {
        setUser(null);
        return true;
      }
      // Whoever was signed in still is: a lost connection must not sign them out.
      console.error("Unexpected error fetching user:", error);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, []);

  const logout = useCallback(async () => {
    await api.auth.logout();
    setUser(null);
  }, []);

  const refreshUser = useCallback(async () => {
    setIsLoading(true);
    return fetchUser();
  }, [fetchUser]);

  const setAiSharing = useCallback(async (allowed: boolean) => {
    await api.users.setAiSharing(allowed);
    setUser((current) => (current ? { ...current, ai_sharing_allowed: allowed } : current));
  }, []);

  // Fetch user on mount
  useEffect(() => {
    void fetchUser();
  }, [fetchUser]);

  // Any answer that says "subscribe first" locks the app at once.
  useEffect(() => {
    const lock = () => {
      setLockedEarly(true);
      setUser((current) => (current ? { ...current, locked: true } : current));
    };
    globalThis.addEventListener(LOCKED_EVENT, lock);
    return () => globalThis.removeEventListener(LOCKED_EVENT, lock);
  }, []);

  // The answer was changed somewhere else: read it again, so the assistant asks.
  useEffect(() => {
    const reread = () => void fetchUser();
    globalThis.addEventListener(AI_PERMISSION_EVENT, reread);
    return () => globalThis.removeEventListener(AI_PERMISSION_EVENT, reread);
  }, [fetchUser]);

  const value: AuthContextType = useMemo(
    () => ({
      user,
      isLoading,
      isAuthenticated: user !== null,
      logout,
      refreshUser,
      setAiSharing,
      lockedEarly,
    }),
    [user, isLoading, logout, refreshUser, setAiSharing, lockedEarly],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }

  return context;
}
