"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { AI_PERMISSION_EVENT, type User, api, AuthError, LOCKED_EVENT } from "../lib/api";
import { lastSignOut, markSignOut } from "../lib/sign-out-mark";
import { forgetForms } from "../lib/trip-form-store";

/** Asking who is signed in again, when the page comes back into view, at most this often. */
const RECHECK_MS = 10_000;
/** Asking again when nobody answered and nobody is known yet, longer each time up to a minute. */
const RETRY_MS = 5_000;

/**
 * How the session ended. `here`: Sign out in this tab. `elsewhere`: in another tab, or
 * someone else signed in since. `refused`: the server no longer accepts it.
 */
export type SignedOut = "here" | "elsewhere" | "refused";

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** Set once the session is known to be over. A server that can't be reached doesn't set it. */
  signedOut: SignedOut | null;
  /** Rejects when the server didn't sign this browser out. */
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

  const [signedOut, setSignedOut] = useState<SignedOut | null>(null);
  const [unanswered, setUnanswered] = useState(0);
  const userId = useRef<string | null>(null);
  // An answer that was on its way when the session ended must not bring the account back.
  const over = useRef(false);
  const known = useRef<SignedOut | null>(null);
  const askedAt = useRef(0);
  const mark = useRef<string | null>(null);

  const endSession = useCallback((how: SignedOut) => {
    // After "refused" someone can still sign in from another tab, so this one keeps asking.
    over.current = how !== "refused";
    known.current = how;
    userId.current = null;
    setUser(null);
    setIsLoading(false);
    setSignedOut((before) => before ?? how);
    // Price alerts name trips, and live outside the pages.
    toast.dismiss();
  }, []);

  const fetchUser = useCallback(async () => {
    askedAt.current = Date.now();
    try {
      const userData = await api.auth.me();
      if (over.current) return true;
      if (userId.current !== null && userId.current !== userData.id) {
        endSession("elsewhere");
        return true;
      }
      userId.current = userData.id;
      known.current = null;
      setSignedOut(null);
      setUser(userData);
      return true;
    } catch (error) {
      if (over.current) return true;
      if (error instanceof AuthError && !error.unreachable) {
        endSession("refused");
        return true;
      }
      // Whoever was signed in still is: a lost connection must not sign them out.
      console.error("Unexpected error fetching user:", error);
      if (userId.current === null && known.current === null) setUnanswered((count) => count + 1);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [endSession]);

  const logout = useCallback(async () => {
    await api.auth.logout();
    markSignOut();
    forgetForms();
    mark.current = lastSignOut();
    endSession("here");
  }, [endSession]);

  // Another tab signed out: clear this one at once. A tab that slept through it is told
  // nothing, so it looks when it wakes, before asking the server.
  useEffect(() => {
    mark.current = lastSignOut();
    const look = () => {
      if (over.current || lastSignOut() === mark.current) return;
      if (known.current === "refused") {
        mark.current = lastSignOut();
        return;
      }
      endSession("elsewhere");
    };
    const wake = () => {
      if (document.visibilityState === "hidden") return;
      look();
      if (!over.current && Date.now() - askedAt.current >= RECHECK_MS) void fetchUser();
    };
    const wakers = ["focus", "pageshow", "online"];
    globalThis.addEventListener("storage", look);
    document.addEventListener("visibilitychange", wake);
    for (const name of wakers) globalThis.addEventListener(name, wake);
    return () => {
      globalThis.removeEventListener("storage", look);
      document.removeEventListener("visibilitychange", wake);
      for (const name of wakers) globalThis.removeEventListener(name, wake);
    };
  }, [endSession, fetchUser]);

  useEffect(() => {
    if (unanswered === 0) return;
    const again = setTimeout(() => void fetchUser(), RETRY_MS * Math.min(unanswered, 12));
    return () => clearTimeout(again);
  }, [unanswered, fetchUser]);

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
      signedOut,
      logout,
      refreshUser,
      setAiSharing,
      lockedEarly,
    }),
    [user, isLoading, signedOut, logout, refreshUser, setAiSharing, lockedEarly],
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
