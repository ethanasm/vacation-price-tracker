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
    // Light go/hold were darkened (spec amended 2026-12-11) so they clear 4.5:1 on soft.
    expect(light["--wf-go"].toUpperCase()).toBe("#006B46");
    expect(light["--wf-hold"].toUpperCase()).toBe("#A8380A");
    expect(dark["--wf-go"].toUpperCase()).toBe("#4ADE9B");
    expect(dark["--wf-hold"].toUpperCase()).toBe("#FF9A62");
  });

  describe.each(Object.keys(themes))("%s contrast", (theme) => {
    const v = themes[theme as keyof typeof themes];
    const hex = (n: string) => v[`--wf-${n}`];
    const texts = ["ink", "muted", "blue", "go", "hold", "stop"];
    const grounds = ["bg", "surface", "soft"];

    for (const t of texts) {
      for (const g of grounds) {
        it(`${t} on ${g} is at least 4.5:1`, () => {
          expect(contrast(hex(t), hex(g))).toBeGreaterThanOrEqual(4.5);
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

  // Phase 6 removed the legacy aliases (shadcn, Aurora, --font-display). The
  // token blocks hold only --wf-* tokens, and @theme only the width classes, so
  // nothing can quietly theme a component past the Wayfinding set again.
  it.each([":root", ".dark", "@theme"])("%s declares only Wayfinding variables", (sel) => {
    const legacy = Object.keys(parseVars(block(sel))).filter((name) => !/^--(wf|breakpoint)-/.test(name));
    expect(legacy).toEqual([]);
  });

  it("has no leftover alias markers or --font-display", () => {
    expect(css).not.toContain("alias: remove in P6");
    expect(css).not.toContain("--font-display");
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
