"use client";

import { useEffect, useState } from "react";
import { Moon, Sun, Monitor, Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { useTheme } from "../../context/ThemeContext";
import menu from "../shell/menu.module.css";
import styles from "./theme-toggle.module.css";

type Mode = "light" | "dark" | "system";

const OPTIONS: { mode: Mode; label: string; Icon: typeof Sun }[] = [
  { mode: "light", label: "Light", Icon: Sun },
  { mode: "dark", label: "Dark", Icon: Moon },
  // "Auto" is the existing time-based `system` mode.
  { mode: "system", label: "Auto", Icon: Monitor },
];

export function ThemeToggle() {
  const { mode, setMode } = useTheme();
  const [mounted, setMounted] = useState(false);

  // Prevent hydration mismatch by only rendering after mount
  useEffect(() => {
    setMounted(true);
  }, []);

  // Render a placeholder with the same dimensions during SSR
  if (!mounted) {
    return (
      <button type="button" className={styles.trigger} aria-label="Theme" disabled>
        <Sun className={styles.icon} aria-hidden="true" />
        <span className={styles.label}>Theme</span>
      </button>
    );
  }

  const current = OPTIONS.find((o) => o.mode === mode) ?? OPTIONS[2];
  const CurrentIcon = current.Icon;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={styles.trigger}
          aria-label={`Theme: ${current.label}`}
        >
          <CurrentIcon className={styles.icon} aria-hidden="true" />
          <span className={styles.label} aria-hidden="true">
            {current.label}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={menu.menu}>
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => setMode(value as Mode)}
        >
          {OPTIONS.map(({ mode: optionMode, label, Icon }) => (
            <DropdownMenuRadioItem
              key={optionMode}
              value={optionMode}
              className={menu.item}
            >
              <Icon className={styles.icon} aria-hidden="true" />
              <span>{label}</span>
              {optionMode === mode ? (
                <Check className={menu.check} aria-hidden="true" />
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
