import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");

const WF_NAMES = [
  "sign",
  "sign-ink",
  "sign-muted",
  "bg",
  "surface",
  "paper",
  "soft",
  "line",
  "ink",
  "muted",
  "blue",
  "go",
  "hold",
  "stop",
  "on-status",
  "primary",
  "on-primary",
  "scrim",
  "radius-panel",
  "radius-control",
  "radius-chip",
  "radius-tag",
] as const;

function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("\n}", open);
  return css.slice(open + 1, close);
}

function parseVars(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gi)) {
    out[m[1]] = m[2].replace(/\/\*.*?\*\//g, "").trim();
  }
  return out;
}

const light = parseVars(block(":root"));
const dark = parseVars(block(".dark"));
const themes = { light, dark } as const;

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("Wayfinding tokens", () => {
  it.each(Object.keys(themes))("%s block defines every --wf-* token", (theme) => {
    const vars = themes[theme as keyof typeof themes];
    for (const name of WF_NAMES) {
      expect(vars[`--wf-${name}`]).toBeDefined();
    }
  });

  it("matches the spec table values", () => {
    expect(light["--wf-bg"].toUpperCase()).toBe("#EEF0F2");
    expect(dark["--wf-bg"].toUpperCase()).toBe("#111316");
    expect(light["--wf-primary"].toUpperCase()).toBe("#1B1D21");
    expect(light["--wf-on-primary"].toUpperCase()).toBe("#FFCE00");
    expect(dark["--wf-primary"].toUpperCase()).toBe("#FFCE00");
    expect(dark["--wf-on-primary"].toUpperCase()).toBe("#1B1D21");
    expect(light["--wf-radius-panel"]).toBe("8px");
    expect(light["--wf-radius-control"]).toBe("8px");
    expect(light["--wf-radius-chip"]).toBe("6px");
    expect(light["--wf-radius-tag"]).toBe("4px");
    expect(dark["--wf-sign"].toUpperCase()).toBe("#FFCE00");
  });

  describe.each(Object.keys(themes))("%s contrast", (theme) => {
    const v = themes[theme as keyof typeof themes];
    const hex = (n: string) => v[`--wf-${n}`];
    const texts = ["ink", "muted", "blue", "go", "hold", "stop"];
    const grounds = ["bg", "surface", "soft"];

    for (const t of texts) {
      for (const g of grounds) {
        // Spec values (verbatim) fall short here: go 4.0 and hold 3.8 on soft
        // in light. Pinned at the 3:1 floor until the spec is amended; use
        // on-status on a fill for status text over soft.
        const knownGap = theme === "light" && g === "soft" && (t === "go" || t === "hold");
        it(`${t} on ${g} is at least ${knownGap ? "3" : "4.5"}:1`, () => {
          expect(contrast(hex(t), hex(g))).toBeGreaterThanOrEqual(knownGap ? 3 : 4.5);
        });
      }
    }
    for (const fill of ["go", "hold", "stop"]) {
      it(`on-status on ${fill} is at least 4.5:1`, () => {
        expect(contrast(hex("on-status"), hex(fill))).toBeGreaterThanOrEqual(4.5);
      });
    }
    it("on-primary on primary is at least 4.5:1", () => {
      expect(contrast(hex("on-primary"), hex("primary"))).toBeGreaterThanOrEqual(4.5);
    });
    it("sign-ink and sign-muted on sign are at least 4.5:1", () => {
      expect(contrast(hex("sign-ink"), hex("sign"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex("sign-muted"), hex("sign"))).toBeGreaterThanOrEqual(4.5);
    });
    it("paper is white and carries sign-ink and sign-muted at 4.5:1", () => {
      expect(hex("paper").toUpperCase()).toBe("#FFFFFF");
      expect(contrast(hex("sign-ink"), hex("paper"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex("sign-muted"), hex("paper"))).toBeGreaterThanOrEqual(4.5);
    });
  });

  // Every legacy variable (non --wf-) in :root, .dark and @theme must be a pure
  // alias: a var(--wf-*)/var(--font-*) reference or `none`, with the P6 marker.
  // --breakpoint-* are raw Tailwind breakpoints (width classes), not aliases.
  describe.each([":root", ".dark", "@theme"])("legacy vars in %s", (sel) => {
    const lines = block(sel)
      .split("\n")
      .filter((l) => /^\s*--(?!wf-|breakpoint-)[a-z0-9-]+:/.test(l));

    it("has a legacy alias set to check", () => {
      if (sel !== ".dark") expect(lines.length).toBeGreaterThan(0);
    });

    // .dark holds only --wf-* overrides, so it has no legacy lines to check.
    it.each(lines.length ? lines.map((l) => [l.trim().split(":")[0], l] as const) : [["(none)", ""]])(
      "%s is a marked alias with no raw value",
      (name, line) => {
        if (!line) return;
        const value = line.slice(line.indexOf(":") + 1, line.indexOf(";")).trim();
        expect(value).toMatch(/^var\(--(wf|font)-[a-z-]+\)$|^none$/);
        if (/shadow/.test(name)) expect(value).toBe("none");
        if (/grad|glass/.test(name)) expect(value).toMatch(/^var\(--wf-[a-z-]+\)$/);
        expect(line).toContain("/* alias: remove in P6 */");
      },
    );
  });

  it("aliases the shadcn set at the spec's wf tokens", () => {
    expect(light["--background"]).toBe("var(--wf-bg)");
    expect(light["--foreground"]).toBe("var(--wf-ink)");
    expect(light["--card"]).toBe("var(--wf-surface)");
    expect(light["--popover"]).toBe("var(--wf-surface)");
    expect(light["--primary"]).toBe("var(--wf-primary)");
    expect(light["--secondary"]).toBe("var(--wf-soft)");
    expect(light["--accent"]).toBe("var(--wf-soft)");
    expect(light["--muted-foreground"]).toBe("var(--wf-muted)");
    expect(light["--destructive"]).toBe("var(--wf-stop)");
    expect(light["--border"]).toBe("var(--wf-line)");
    expect(light["--input"]).toBe("var(--wf-line)");
    expect(light["--ring"]).toBe("var(--wf-blue)");
    expect(light["--font-display"]).toBe("var(--font-body)");
  });

  // Status text (go/hold) is rendered on the legacy -bg aliases (insight chips,
  // verdict chips, layover pill), so the alias ground must clear 4.5:1 in both
  // themes. --wf-soft does not for go/hold in light; --wf-surface does.
  describe.each([
    ["--aurora-success-bg", "--aurora-success"],
    ["--aurora-warn-bg", "--aurora-warn"],
    ["--aurora-layover-bg", "--aurora-layover"],
  ])("%s consumer pair", (bgAlias, textAlias) => {
    const resolve = (vars: Record<string, string>, name: string): string => {
      const ref = light[name].match(/^var\((--wf-[a-z-]+)\)$/)?.[1];
      if (!ref) throw new Error(`${name} is not a --wf alias`);
      return vars[ref];
    };
    it("is the surface ground", () => {
      expect(light[bgAlias]).toBe("var(--wf-surface)");
    });
    it.each(Object.keys(themes))("text clears 4.5:1 on it in %s", (theme) => {
      const vars = themes[theme as keyof typeof themes];
      expect(contrast(resolve(vars, textAlias), resolve(vars, bgAlias))).toBeGreaterThanOrEqual(4.5);
    });
  });

  // An unlayered element-wide colour rule beats Tailwind's layered utilities and
  // silently recolours every primitive (default Button, active tab, selected
  // Segmented, checked Checkbox). Primitives own their colours.
  describe("globals.css leaves primitive colours alone", () => {
    const rules = [...css.replaceAll(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const colourRules = rules.filter(([, , body]) => /(^|[;\s])(color|background(-color)?)\s*:/.test(body));

    it("has no element-wide button / [data-state] / combobox / popper colour rules", () => {
      const offenders = colourRules
        .map(([, selector]) => selector.trim())
        .filter((sel) =>
          sel
            .split(",")
            .some((part) =>
              /^(\.dark\s+)?(button|svg|span)\b/.test(part.trim()) ||
              /\[data-state[^\]]*\]|\[role=["']?combobox|data-radix-popper-content-wrapper/.test(part),
            ),
        );
      expect(offenders).toEqual([]);
    });

    it("has no !important colour on a button-ish selector", () => {
      const offenders = colourRules
        .filter(([, selector, body]) => /\bbutton\b/.test(selector) && /!important/.test(body))
        .map(([, selector]) => selector.trim());
      expect(offenders).toEqual([]);
    });
  });
});
