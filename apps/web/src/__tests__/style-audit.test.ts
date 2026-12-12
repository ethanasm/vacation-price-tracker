/**
 * Static half of the Wayfinding responsive audit (the browser half is
 * `e2e/responsive-audit.spec.ts`).
 *
 * Scans `src/**\/*.module.css`, `*.tsx` and `*.ts` (tests and `.d.ts` excluded)
 * for colour literals (hex, rgb/hsl/hwb/lab/lch/oklab/oklch), Tailwind palette
 * classes and off-grid media queries. Everything must come from the `--wf-*`
 * tokens and the four width classes (min-width 700 / 1100 / 1400, or the
 * matching max-width 699 / 1099 / 1399). `globals.css` is exempt: it is where
 * the tokens are defined.
 *
 * The redesign is done, so any offender fails, and `redesign-fixmes.json` must
 * stay empty: the registry cannot grow back.
 */
import fs from "node:fs";
import path from "node:path";

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const SRC_ROOT = path.join(WEB_ROOT, "src");

const ALLOWED_MIN = new Set([700, 1100, 1400]);
const ALLOWED_MAX = new Set([699, 1099, 1399]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      walk(full, out);
    } else if (/\.module\.css$/.test(entry.name) || (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

/** Drops comments so a commented-out colour does not count. */
function stripComments(source: string, isCss: boolean): string {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, "");
  if (isCss) return noBlock;
  return noBlock
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

// #rgb / #rgba / #rrggbb / #rrggbbaa as a colour token. The lookbehind skips
// URL fragments and HTML ids ("page#abc", "/#fff", "&#123").
const HEX_COLOUR = /(?<![\w/&?=-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
// Colour functions with literal channels; `rgb(var(--x))` composes a token and is fine.
const COLOUR_FN_LITERAL = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*(?!var\()/g;
// Tailwind's built-in palette (`text-red-500`, `bg-white`, `hover:border-slate-200/50`):
// the redesign removed it from the theme's vocabulary, so a palette class is a raw colour.
const PALETTE_CLASS =
  /(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|placeholder|accent|caret|decoration|shadow)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)|white|black)(?![\w-])/g;
const WIDTH_FEATURE = /\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/g;

function offencesIn(file: string): string[] {
  const isCss = file.endsWith(".css");
  const source = stripComments(fs.readFileSync(file, "utf8"), isCss);
  const found: string[] = [];

  for (const match of source.matchAll(HEX_COLOUR)) found.push(`hex colour ${match[0]}`);
  for (const match of source.matchAll(COLOUR_FN_LITERAL)) found.push(`${match[0].trim()} literal`);
  for (const match of source.matchAll(PALETTE_CLASS)) found.push(`palette class ${match[0]}`);
  for (const match of source.matchAll(WIDTH_FEATURE)) {
    const allowed = match[1] === "min" ? ALLOWED_MIN : ALLOWED_MAX;
    if (!allowed.has(Number(match[2]))) found.push(`media query ${match[1]}-width ${match[2]}px`);
  }
  return found;
}

describe("style audit (colour literals, palette classes, off-grid media queries)", () => {
  const offenders: string[] = [];
  for (const file of walk(SRC_ROOT)) {
    const found = offencesIn(file);
    if (found.length > 0) {
      offenders.push(`${path.relative(WEB_ROOT, file).split(path.sep).join("/")}: ${[...new Set(found)].join(", ")}`);
    }
  }

  it("has no offenders", () => {
    expect(offenders).toEqual([]);
  });
});

describe("redesign-fixmes.json registry", () => {
  it("is empty: the audits fail on any row", () => {
    expect(JSON.parse(fs.readFileSync(path.join(WEB_ROOT, "redesign-fixmes.json"), "utf8"))).toEqual([]);
  });
});

describe("offencesIn patterns", () => {
  const probe = (text: string) => {
    const tmp = path.join(require("node:os").tmpdir(), `style-audit-probe-${process.pid}.tsx`);
    fs.writeFileSync(tmp, text);
    try {
      return offencesIn(tmp);
    } finally {
      fs.unlinkSync(tmp);
    }
  };

  it.each([
    ['const c = "#1a2b3c";', "hex colour #1a2b3c"],
    ['style={{ color: "rgb(1, 2, 3)" }}', "rgb( literal"],
    ['style={{ color: "hsl(210 40% 50%)" }}', "hsl( literal"],
    ['style={{ color: "oklch(0.7 0.1 200)" }}', "oklch( literal"],
    ['className="text-red-500"', "palette class text-red-500"],
    ['className="hover:bg-white/80"', "palette class bg-white"],
    ['className="border-x-slate-200"', "palette class border-x-slate-200"],
    ["@media (max-width: 820px) {}", "media query max-width 820px"],
  ])("flags %s", (text, expected) => {
    expect(probe(text)).toContain(expected);
  });

  it.each([
    'style={{ color: "rgb(var(--x))" }}',
    'className="text-[var(--wf-ink)] bg-[var(--wf-surface)]"',
    'href="/trips#abc"',
    "@media (min-width: 1100px) {}",
    'const label = "Lab(";',
    "// const c = \"#ffffff\";",
  ])("passes %s", (text) => {
    expect(probe(text)).toEqual([]);
  });
});
