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
import { type User, api, AuthError, LOCKED_EVENT } from "../lib/api";

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  logout: () => Promise<void>;
  /** Asks who is signed in. False when nobody answered, which changes nothing. */
  refreshUser: () => Promise<boolean>;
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

  const value: AuthContextType = useMemo(
    () => ({
      user,
      isLoading,
      isAuthenticated: user !== null,
      logout,
      refreshUser,
      lockedEarly,
    }),
    [user, isLoading, logout, refreshUser, lockedEarly],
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
