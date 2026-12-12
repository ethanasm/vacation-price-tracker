import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(
  join(__dirname, "..", "app", "globals.css"),
  "utf8",
);

// Phase 1 re-pointed every Aurora variable at a --wf-* token (removed in P6).
describe("Aurora design tokens are aliases of Wayfinding tokens", () => {
  it.each([
    ["--aurora-violet", "--wf-primary"],
    ["--aurora-violet-deep", "--wf-primary"],
    ["--aurora-page", "--wf-bg"],
    ["--aurora-surface", "--wf-surface"],
    ["--aurora-card", "--wf-surface"],
    ["--aurora-chip", "--wf-soft"],
    ["--aurora-hairline", "--wf-line"],
    ["--aurora-selected-border", "--wf-ink"],
    ["--aurora-ink", "--wf-ink"],
    ["--aurora-muted", "--wf-muted"],
    ["--aurora-success", "--wf-go"],
    ["--aurora-warn", "--wf-hold"],
    ["--aurora-layover", "--wf-hold"],
    ["--aurora-on-chip", "--wf-ink"],
    ["--aurora-violet-text", "--wf-blue"],
    ["--aurora-grad-primary", "--wf-primary"],
    ["--aurora-grad-total", "--wf-primary"],
  ])("%s resolves through %s", (name, target) => {
    expect(css).toMatch(new RegExp(`${name}:\\s*var\\(${target}\\);`));
  });

  it("has no shadows or gradients left in the Aurora set", () => {
    expect(css).toMatch(/--aurora-shadow-card:\s*none/);
    expect(css).toMatch(/--aurora-shadow-btn:\s*none/);
    expect(css).not.toMatch(/--aurora-grad-[a-z]+:\s*linear-gradient/);
  });

  it("no longer carries a second dark block for Aurora", () => {
    expect(css).not.toContain("AURORA DARK THEME");
  });

  it.each([
    ".aurora-logo",
    ".aurora-avatar",
    ".aurora-total-card",
    ".aurora-chip-active",
    ".aurora-chip-paused",
    ".aurora-chip-nonstop",
    ".aurora-chip-stop",
    ".aurora-card",
    ".aurora-hairline",
    ".aurora-layover-pill",
  ])("defines utility class %s", (cls) => {
    expect(css).toContain(cls);
  });
});
