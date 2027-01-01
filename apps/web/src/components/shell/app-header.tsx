"use client";

import { toast } from "sonner";
import { Plane, LogOut, Settings } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { ThemeToggle } from "../ui/theme-toggle";
import { useAuth } from "../../context/AuthContext";
import menu from "./menu.module.css";
import styles from "./app-header.module.css";

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function getInitials(email: string): string {
  const name = email.split("@")[0];
  // Handle common email patterns like first.last or firstlast
  const parts = name.split(/[._-]/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function getDisplayName(email: string): string {
  const name = email.split("@")[0];
  // Convert first.last or first_last to "First Last"
  return name
    .split(/[._-]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

/** Brand, theme menu and account menu. Always drawn in the sign colours. */
export function AppHeader() {
  const { user, isLoading, logout } = useAuth();
  const router = useRouter();

  const handleSignOut = async () => {
    try {
      // The layout leaves for the landing page.
      await logout();
    } catch {
      toast.error("Couldn't sign you out", { description: "Please try again." });
    }
  };

  return (
    <div className={styles.header}>
      <div className={styles.brand}>
        <span className={styles.brandIcon} aria-hidden="true">
          <Plane />
        </span>
        <span className={styles.brandName}>Price Tracker</span>
      </div>

      <div className={styles.controls}>
        <ThemeToggle />
        {isLoading || !user ? (
          <button
            type="button"
            className={styles.account}
            aria-label="Account menu"
            disabled
          >
            <span className={styles.avatar}>--</span>
          </button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={styles.account}
                aria-label={`Account menu, ${user.email}`}
              >
                <span className={styles.avatar} aria-hidden="true">
                  {getInitials(user.email)}
                </span>
                <span className={styles.details} aria-hidden="true">
                  <span className={styles.greeting}>{getGreeting()},</span>
                  <span className={styles.userName}>{getDisplayName(user.email)}</span>
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={menu.menu}>
              <DropdownMenuLabel className={menu.heading}>{user.email}</DropdownMenuLabel>
              <DropdownMenuSeparator className={menu.rule} />
              <DropdownMenuItem
                className={menu.item}
                onClick={() => router.push("/trips/settings")}
              >
                <Settings size={20} aria-hidden="true" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuItem className={menu.item} onClick={handleSignOut}>
                <LogOut size={20} aria-hidden="true" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
