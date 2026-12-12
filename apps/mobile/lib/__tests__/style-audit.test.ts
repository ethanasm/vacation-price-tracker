/**
 * Wayfinding style audit + fixme registry (P3-T5).
 *
 * Scans `app/**` and `components/**` source for the Aurora-era leftovers the
 * redesign removes, and checks each finding against `redesign-fixmes.json`:
 *
 * - `hex`             a quoted hex colour literal (`'#FFFFFF'`)
 * - `rgba`            an `rgba(` colour literal
 * - `tokens-import`   a static `tokens` / `lightTokens` / `darkTokens` import
 *                     from the theme (screens read colours via `useTheme()`)
 * - `gradient-button` a `GradientButton` import or JSX use (alias of `Button`)
 * - `linear-gradient` an `expo-linear-gradient` import, or a `LinearGradient`
 *                     import from any module (react-native-svg too): Wayfinding is flat
 *
 * A finding is a (file, check) pair. Every finding must be covered by a
 * registry row for that file listing that check, or the run fails with "new
 * finding, fix it or add a row". A row listing a check that no longer fails
 * fails with "stale fixme, delete the row" (naming the stale check, so a row
 * with several checks can be trimmed instead). Rows without `checks` are hand
 * rows: not machine-verified, cleared by their owner.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export const CHECKS = ['hex', 'rgba', 'tokens-import', 'gradient-button', 'linear-gradient'] as const;
export type Check = (typeof CHECKS)[number];

export const KINDS = ['overflow', 'target', 'bare-icon', 'legacy-style'] as const;

/** Phase 4 owners → the id AREA their rows use. P6 is cleanup. */
export const OWNER_AREAS: Record<string, readonly string[]> = {
  'P4-A': ['SIGNIN'],
  'P4-B': ['TRIPS'],
  'P4-C': ['CHAT'],
  'P4-D': ['TRIP'],
  'P4-E': ['FORM'],
  'P4-F': ['SET'],
  P6: ['SHELL', 'MISC'],
};

/** The `SCREEN` values of e2e/flows/redesign-shots.yaml. */
export const ROUTES = ['sign-in', 'trips', 'chat', 'trip', 'new', 'edit', 'settings'] as const;

export interface FixmeRow {
  id: string;
  kind: (typeof KINDS)[number];
  route?: string;
  file: string;
  widths?: number[];
  owner: string;
  note: string;
  checks?: Check[];
}

/** Files allowed to name `GradientButton`: its definition and the barrel. */
const GRADIENT_BUTTON_HOME = new Set(['components/aurora/gradient-button.tsx', 'components/aurora/index.ts']);

const PATTERNS: Record<Check, RegExp> = {
  hex: /['"`]#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})['"`]/,
  rgba: /\brgba\s*\(/,
  'tokens-import':
    /\bimport\s+(?:type\s+)?(?:\w+\s*,\s*)?\{[^}]*\b(?:tokens|lightTokens|darkTokens)\b[^}]*\}\s*from\s*['"][^'"]*\btheme(?:\/tokens|\/index)?['"]/,
  'gradient-button': /<GradientButton\b|\bimport\s+(?:type\s+)?(?:\w+\s*,\s*)?\{[^}]*\bGradientButton\b[^}]*\}\s*from/,
  'linear-gradient':
    /\bfrom\s*['"]expo-linear-gradient['"]|\brequire\(\s*['"]expo-linear-gradient['"]\s*\)|\bimport\s+(?:\w+\s*,\s*)?\{[^}]*\bLinearGradient\b[^}]*\}\s*from/,
};

/** Pure: the checks that fail for one source file (`relPath` relative to apps/mobile). */
export function findChecks(relPath: string, source: string): Check[] {
  return CHECKS.filter((check) => {
    if (check === 'gradient-button' && GRADIENT_BUTTON_HOME.has(relPath)) return false;
    return PATTERNS[check].test(source);
  });
}

/** `.ts` / `.tsx` files under `dirs` (relative to `root`), skipping `__tests__`. Paths use `/`. */
export function listSourceFiles(root: string, dirs: readonly string[]): string[] {
  const walk = (rel: string): string[] =>
    readdirSync(path.join(root, rel)).flatMap((name) => {
      const childRel = `${rel}/${name}`;
      if (statSync(path.join(root, childRel)).isDirectory()) return name === '__tests__' ? [] : walk(childRel);
      return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') ? [childRel] : [];
    });
  return dirs.flatMap(walk).sort();
}

/** Pure: compare findings (file → failing checks) with the machine rows of the registry. */
export function auditFindings(findings: ReadonlyMap<string, readonly Check[]>, rows: readonly FixmeRow[]): string[] {
  const errors: string[] = [];
  const covered = new Map<string, Set<Check>>();
  for (const row of rows) {
    if (!row.checks) continue;
    const failing = findings.get(row.file) ?? [];
    for (const check of row.checks) {
      if (!failing.includes(check)) {
        errors.push(`${row.id}: stale fixme, delete the row (${row.file} no longer fails "${check}")`);
      }
      const set = covered.get(row.file) ?? new Set<Check>();
      set.add(check);
      covered.set(row.file, set);
    }
  }
  for (const [file, checks] of findings) {
    for (const check of checks) {
      if (!covered.get(file)?.has(check)) {
        errors.push(`${file}: new finding "${check}", fix it or add a row`);
      }
    }
  }
  return errors;
}

/** Pure: shape errors in the registry. `fileExists` takes a path relative to apps/mobile. */
export function validateRegistry(rows: unknown, fileExists: (rel: string) => boolean): string[] {
  if (!Array.isArray(rows)) return ['registry must be a JSON array'];
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const [i, raw] of rows.entries()) {
    const row = raw as Partial<FixmeRow>;
    const at = typeof row?.id === 'string' ? row.id : `row ${i}`;
    const match = typeof row?.id === 'string' ? /^M-([A-Z]+)-(\d+)$/.exec(row.id) : null;
    if (!match) errors.push(`${at}: id must look like M-<AREA>-<n>`);
    else if (ids.has(row.id!)) errors.push(`${at}: duplicate id`);
    else ids.add(row.id!);
    if (!KINDS.includes(row.kind as FixmeRow['kind'])) errors.push(`${at}: unknown kind "${row.kind}"`);
    const areas = typeof row.owner === 'string' ? OWNER_AREAS[row.owner] : undefined;
    if (!areas) errors.push(`${at}: unknown owner "${row.owner}"`);
    else if (match && !areas.includes(match[1])) errors.push(`${at}: area ${match[1]} does not match owner ${row.owner}`);
    if (typeof row.file !== 'string' || !fileExists(row.file)) errors.push(`${at}: file "${row.file}" does not exist`);
    if (typeof row.note !== 'string' || row.note.trim() === '') errors.push(`${at}: note is required`);
    if (row.route !== undefined && !ROUTES.includes(row.route as (typeof ROUTES)[number])) {
      errors.push(`${at}: unknown route "${row.route}"`);
    }
    if (row.widths !== undefined && !(Array.isArray(row.widths) && row.widths.every((w) => Number.isInteger(w) && w > 0))) {
      errors.push(`${at}: widths must be positive integers`);
    }
    if (row.checks !== undefined) {
      const checks = row.checks as unknown[];
      if (!Array.isArray(checks) || checks.length === 0) errors.push(`${at}: checks must be a non-empty array`);
      else {
        for (const c of checks) if (!CHECKS.includes(c as Check)) errors.push(`${at}: unknown check "${String(c)}"`);
        if (new Set(checks).size !== checks.length) errors.push(`${at}: duplicate check`);
      }
    }
  }
  return errors;
}

const ROOT = path.resolve(__dirname, '../..');
const REGISTRY_PATH = path.join(ROOT, 'redesign-fixmes.json');

function loadRegistry(): unknown {
  return JSON.parse(readFileSync(REGISTRY_PATH, 'utf8'));
}

function scanTree(): Map<string, Check[]> {
  const findings = new Map<string, Check[]>();
  for (const rel of listSourceFiles(ROOT, ['app', 'components'])) {
    const checks = findChecks(rel, readFileSync(path.join(ROOT, rel), 'utf8'));
    if (checks.length > 0) findings.set(rel, checks);
  }
  return findings;
}

describe('style audit helpers', () => {
  it('finds each check in an inline fixture', () => {
    const src = [
      "import { LinearGradient } from 'expo-linear-gradient';",
      "import { tokens } from '@/lib/theme';",
      "import { AuroraCard, GradientButton } from '@/components/aurora';",
      "const s = { color: '#FFFFFF', bg: 'rgba(0,0,0,0.4)' };",
      '<GradientButton label="Go" onPress={go} />',
    ].join('\n');
    assert.deepEqual(findChecks('app/x.tsx', src), [...CHECKS]);
  });

  it('matches each spelling it should', () => {
    for (const hex of ['"#fff"', "'#FFFF'", "'#1B1D21'", '`#00000080`']) {
      assert.deepEqual(findChecks('a.tsx', `fill=${hex}`), ['hex'], hex);
    }
    assert.deepEqual(findChecks('a.tsx', "rgba (1, 2, 3, 0.5)"), ['rgba']);
    for (const imp of [
      "import { tokens } from '../lib/theme';",
      "import { useTheme, lightTokens } from '@/lib/theme/tokens';",
      "import {\n  darkTokens,\n} from \"@/lib/theme/index\";",
    ]) {
      assert.deepEqual(findChecks('a.tsx', imp), ['tokens-import'], imp);
    }
    assert.deepEqual(findChecks('a.tsx', "import {\n  Button,\n  GradientButton,\n} from './aurora';"), ['gradient-button']);
    assert.deepEqual(findChecks('a.tsx', "const LG = require('expo-linear-gradient');"), ['linear-gradient']);
    assert.deepEqual(
      findChecks('a.tsx', "import Svg, {\n  LinearGradient as SvgGradient,\n  Stop,\n} from 'react-native-svg';"),
      ['linear-gradient'],
    );
  });

  it('ignores the allowed spellings', () => {
    const src = [
      "import { useTheme, type Tokens } from '@/lib/theme';",
      'const { tokens } = useTheme();',
      "const c = tokens.color.ink; // see issue #123, colour #FFF in wf.css",
      '// GradientButton is an alias of Button; LinearGradient is gone',
      "const rgb = 'rgb(1, 2, 3)';",
    ].join('\n');
    assert.deepEqual(findChecks('app/x.tsx', src), []);
  });

  it('lets GradientButton live in its own file and the barrel', () => {
    const def = 'export function GradientButton() {}\n<GradientButton />';
    assert.deepEqual(findChecks('components/aurora/gradient-button.tsx', def), []);
    assert.deepEqual(findChecks('components/aurora/index.ts', "export { GradientButton } from './gradient-button';"), []);
    assert.deepEqual(findChecks('components/aurora/other.tsx', def), ['gradient-button']);
  });

  it('reports new findings and stale checks', () => {
    const row = (id: string, file: string, checks?: Check[]): FixmeRow => ({
      id,
      kind: 'legacy-style',
      file,
      owner: 'P6',
      note: 'n',
      checks,
    });
    const findings = new Map<string, Check[]>([
      ['a.tsx', ['hex', 'rgba']],
      ['b.tsx', ['linear-gradient']],
    ]);
    assert.deepEqual(auditFindings(findings, [row('M-MISC-1', 'a.tsx', ['hex', 'rgba']), row('M-MISC-2', 'b.tsx', ['linear-gradient'])]), []);
    assert.deepEqual(auditFindings(findings, [row('M-MISC-1', 'a.tsx', ['hex']), row('M-MISC-2', 'b.tsx', ['linear-gradient'])]), [
      'a.tsx: new finding "rgba", fix it or add a row',
    ]);
    assert.deepEqual(
      auditFindings(findings, [
        row('M-MISC-1', 'a.tsx', ['hex', 'rgba', 'gradient-button']),
        row('M-MISC-2', 'b.tsx', ['linear-gradient']),
        row('M-MISC-3', 'c.tsx'),
      ]),
      ['M-MISC-1: stale fixme, delete the row (a.tsx no longer fails "gradient-button")'],
    );
  });

  it('flags registry shape errors', () => {
    const exists = (rel: string) => rel === 'app/ok.tsx';
    const good = { id: 'M-TRIPS-1', kind: 'target', file: 'app/ok.tsx', owner: 'P4-B', note: 'n', route: 'trips' };
    assert.deepEqual(validateRegistry([good], exists), []);
    assert.deepEqual(validateRegistry({}, exists), ['registry must be a JSON array']);
    assert.deepEqual(
      validateRegistry(
        [
          good,
          good,
          { id: 'W-HOME-1', kind: 'big', file: 'app/missing.tsx', owner: 'P2-B', note: '' },
          { id: 'M-CHAT-1', kind: 'target', file: 'app/ok.tsx', owner: 'P4-B', note: 'n', route: 'home', widths: [0], checks: ['hex', 'hex', 'blue'] },
          { id: 'M-SET-1', kind: 'target', file: 'app/ok.tsx', owner: 'P4-F', note: 'n', checks: [] },
        ],
        exists,
      ),
      [
        'M-TRIPS-1: duplicate id',
        'W-HOME-1: id must look like M-<AREA>-<n>',
        'W-HOME-1: unknown kind "big"',
        'W-HOME-1: unknown owner "P2-B"',
        'W-HOME-1: file "app/missing.tsx" does not exist',
        'W-HOME-1: note is required',
        'M-CHAT-1: area CHAT does not match owner P4-B',
        'M-CHAT-1: unknown route "home"',
        'M-CHAT-1: widths must be positive integers',
        'M-CHAT-1: unknown check "blue"',
        'M-CHAT-1: duplicate check',
        'M-SET-1: checks must be a non-empty array',
      ],
    );
  });
});

describe('redesign-fixmes.json', () => {
  it('is well formed', () => {
    assert.deepEqual(
      validateRegistry(loadRegistry(), (rel) => existsSync(path.join(ROOT, rel))),
      [],
    );
  });

  it('scans a non-empty source tree', () => {
    const files = listSourceFiles(ROOT, ['app', 'components']);
    assert.ok(files.includes('app/(auth)/sign-in.tsx'), 'sign-in.tsx is scanned');
    assert.ok(!files.some((f) => f.includes('__tests__')), '__tests__ is skipped');
  });

  it('covers every finding in app/** and components/** with a live row', () => {
    assert.deepEqual(auditFindings(scanTree(), loadRegistry() as FixmeRow[]), []);
  });
});
