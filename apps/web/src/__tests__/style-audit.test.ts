/**
 * Static half of the Wayfinding responsive audit (the browser half is
 * `e2e/responsive-audit.spec.ts`).
 *
 * Scans `src/**\/*.module.css` and `src/**\/*.tsx` (tests excluded) for colour
 * literals and off-grid media queries. Everything must come from the `--wf-*`
 * tokens and the four width classes (min-width 700 / 1100 / 1400, or the
 * matching max-width 699 / 1099 / 1399). `globals.css` is exempt: it is where
 * the tokens are defined.
 *
 * Offending files must have a `legacy-style` row in `redesign-fixmes.json`; a
 * row whose file is now clean fails with "stale fixme, delete the row".
 */
import fs from "node:fs";
import path from "node:path";
import { AUDIT_ROUTES } from "../../e2e/audit-routes";

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const SRC_ROOT = path.join(WEB_ROOT, "src");

const ALLOWED_MIN = new Set([700, 1100, 1400]);
const ALLOWED_MAX = new Set([699, 1099, 1399]);

interface Fixme {
  id: string;
  kind: string;
  route: string;
  file?: string;
  widths: number[];
  owner: string;
  note?: string;
  manual?: boolean;
  max?: number;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      walk(full, out);
    } else if (/\.module\.css$/.test(entry.name) || (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name))) {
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
// rgb()/rgba() with literal channels; `rgb(var(--x))` composes a token and is fine.
const RGB_LITERAL = /\brgba?\(\s*(?!var\()/g;
const WIDTH_FEATURE = /\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/g;

function offencesIn(file: string): string[] {
  const isCss = file.endsWith(".css");
  const source = stripComments(fs.readFileSync(file, "utf8"), isCss);
  const found: string[] = [];

  for (const match of source.matchAll(HEX_COLOUR)) found.push(`hex colour ${match[0]}`);
  for (const match of source.matchAll(RGB_LITERAL)) found.push(`${match[0].trim()} literal`);
  for (const match of source.matchAll(WIDTH_FEATURE)) {
    const allowed = match[1] === "min" ? ALLOWED_MIN : ALLOWED_MAX;
    if (!allowed.has(Number(match[2]))) found.push(`media query ${match[1]}-width ${match[2]}px`);
  }
  return found;
}

function loadLegacyRows(): Fixme[] {
  const rows: Fixme[] = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, "redesign-fixmes.json"), "utf8"));
  return rows.filter((row) => row.kind === "legacy-style");
}

describe("style audit (colour literals and off-grid media queries)", () => {
  const offenders = new Map<string, string[]>();
  for (const file of walk(SRC_ROOT)) {
    const found = offencesIn(file);
    if (found.length > 0) offenders.set(path.relative(WEB_ROOT, file).split(path.sep).join("/"), found);
  }
  const rows = loadLegacyRows();
  const rowFiles = new Set(rows.map((row) => row.file));

  it("has no unregistered offenders", () => {
    const unregistered = [...offenders.entries()]
      .filter(([file]) => !rowFiles.has(file))
      .map(([file, found]) => `${file}: ${[...new Set(found)].join(", ")}`);
    expect(unregistered).toEqual([]);
  });

  it("has no stale legacy-style rows", () => {
    const stale = rows
      .filter((row) => !row.file || !offenders.has(row.file))
      .map((row) => `stale fixme, delete the row: ${row.id} (${row.file})`);
    expect(stale).toEqual([]);
  });

  it("gives every legacy-style row an owner and a file", () => {
    const incomplete = rows.filter((row) => !row.owner || !row.file).map((row) => row.id);
    expect(incomplete).toEqual([]);
  });
});

describe("redesign-fixmes.json registry", () => {
  const rows: Fixme[] = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, "redesign-fixmes.json"), "utf8"));
  const routeIds = new Set(AUDIT_ROUTES.map((r) => r.id));
  const KINDS = new Set(["overflow", "target", "bare-icon", "contrast", "legacy-style"]);
  const OWNERS = new Set(["P2-A", "P2-B", "P2-C", "P2-D", "P2-E", "P2-F", "P2-Z"]);
  const auditRows = rows.filter((row) => row.kind !== "legacy-style" && !row.manual);

  it("has unique ids", () => {
    const ids = rows.map((row) => row.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("uses only known kinds and owners", () => {
    expect(rows.filter((row) => !KINDS.has(row.kind)).map((row) => row.id)).toEqual([]);
    expect(rows.filter((row) => !OWNERS.has(row.owner)).map((row) => row.id)).toEqual([]);
  });

  it("points every row at an AUDIT_ROUTES id (or * for legacy-style rows)", () => {
    const bad = rows
      .filter((row) => !(routeIds.has(row.route) || (row.kind === "legacy-style" && row.route === "*")))
      .map((row) => `${row.id}: ${row.route}`);
    expect(bad).toEqual([]);
  });

  it("gives every non-manual audit row widths from the grid and a max of at least 1", () => {
    const grid = new Set([390, 820, 1180, 1440]);
    const bad = auditRows
      .filter(
        (row) =>
          !Array.isArray(row.widths) ||
          row.widths.length === 0 ||
          row.widths.some((w) => !grid.has(w)) ||
          !(typeof row.max === "number" && row.max >= 1),
      )
      .map((row) => row.id);
    expect(bad).toEqual([]);
  });
});
