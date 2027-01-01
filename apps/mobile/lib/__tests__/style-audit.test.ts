/**
 * Wayfinding style audit.
 *
 * Scans `app/**` and `components/**` source for the Aurora-era leftovers the
 * redesign removed, so they cannot come back:
 *
 * - `hex`             a quoted hex colour literal (`'#FFFFFF'`)
 * - `colour-fn`       a colour function literal: `rgb(`, `rgba(`, `hsl(`, `hwb(`,
 *                     `lab(`, `lch(`, `oklab(`, `oklch(` (lower case, so copy such as
 *                     "Lab (" passes)
 * - `tokens-import`   a static `tokens` / `lightTokens` / `darkTokens` import
 *                     from the theme (screens read colours via `useTheme()`)
 * - `gradient-button` a `GradientButton` import or JSX use
 * - `linear-gradient` an `expo-linear-gradient` import, or a `LinearGradient`
 *                     import from any module (react-native-svg too): Wayfinding is flat.
 *                     `GRADIENTS` is the one exception: the trip page's approved
 *                     design (Trip Detail v1) draws three.
 *
 * Every occurrence is reported with its line, and any finding fails the run.
 * `redesign-fixmes.json` held the known failures while the redesign was built;
 * it is now empty, and a row in it fails too.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export const CHECKS = ['hex', 'colour-fn', 'tokens-import', 'gradient-button', 'linear-gradient'] as const;
export type Check = (typeof CHECKS)[number];

export interface Finding {
  check: Check;
  line: number;
}

const PATTERNS: Record<Check, RegExp> = {
  hex: /['"`]#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})['"`]/g,
  'colour-fn': /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\s*\(/g,
  'tokens-import':
    /\bimport\s+(?:type\s+)?(?:\w+\s*,\s*)?\{[^}]*\b(?:tokens|lightTokens|darkTokens)\b[^}]*\}\s*from\s*['"][^'"]*\btheme(?:\/tokens|\/index)?['"]/g,
  'gradient-button': /<GradientButton\b|\bimport\s+(?:type\s+)?(?:\w+\s*,\s*)?\{[^}]*\bGradientButton\b[^}]*\}\s*from/g,
  'linear-gradient':
    /\bfrom\s*['"]expo-linear-gradient['"]|\brequire\(\s*['"]expo-linear-gradient['"]\s*\)|\bimport\s+(?:\w+\s*,\s*)?\{[^}]*\bLinearGradient\b[^}]*\}\s*from/g,
};

/** Pure: every occurrence of every check in one source file, in check then line order. */
export function findOffences(source: string): Finding[] {
  const lineAt = (index: number) => source.slice(0, index).split('\n').length;
  return CHECKS.flatMap((check) => [...source.matchAll(PATTERNS[check])].map((m) => ({ check, line: lineAt(m.index) })));
}

/** Pure: the checks that fail for one source file, each once. */
export function findChecks(source: string): Check[] {
  return [...new Set(findOffences(source).map((f) => f.check))];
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

const ROOT = path.resolve(__dirname, '../..');
const GRADIENTS = 'components/trip-detail/gradients.tsx';
const REGISTRY_PATH = path.join(ROOT, 'redesign-fixmes.json');

function scanTree(): string[] {
  return listSourceFiles(ROOT, ['app', 'components']).flatMap((rel) =>
    findOffences(readFileSync(path.join(ROOT, rel), 'utf8'))
      .filter(({ check }) => check !== 'linear-gradient' || rel !== GRADIENTS)
      .map((f) => `${rel}:${f.line} ${f.check}`),
  );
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
    assert.deepEqual(findChecks(src), [...CHECKS]);
  });

  it('counts every occurrence, with its line', () => {
    const src = [
      "const a = '#FFFFFF';",
      "const b = { fg: '#000', bg: '#111' };",
      "const c = 'rgba(0,0,0,0.4)';",
      "const d = 'rgba(1,1,1,0.4)';",
    ].join('\n');
    assert.deepEqual(findOffences(src), [
      { check: 'hex', line: 1 },
      { check: 'hex', line: 2 },
      { check: 'hex', line: 2 },
      { check: 'colour-fn', line: 3 },
      { check: 'colour-fn', line: 4 },
    ]);
  });

  it('reports a multi-line import at the line it starts on', () => {
    const src = "const x = 1;\nimport {\n  Button,\n  GradientButton,\n} from './aurora';";
    assert.deepEqual(findOffences(src), [{ check: 'gradient-button', line: 2 }]);
  });

  it('matches each spelling it should', () => {
    for (const hex of ['"#fff"', "'#FFFF'", "'#1B1D21'", '`#00000080`']) {
      assert.deepEqual(findChecks(`fill=${hex}`), ['hex'], hex);
    }
    for (const fn of ['rgba (1, 2, 3, 0.5)', 'rgb(1, 2, 3)', 'hsl(0 0% 50%)', 'oklch(0.7 0.1 200)']) {
      assert.deepEqual(findChecks(fn), ['colour-fn'], fn);
    }
    for (const imp of [
      "import { tokens } from '../lib/theme';",
      "import { useTheme, lightTokens } from '@/lib/theme/tokens';",
      'import {\n  darkTokens,\n} from "@/lib/theme/index";',
    ]) {
      assert.deepEqual(findChecks(imp), ['tokens-import'], imp);
    }
    assert.deepEqual(findChecks("const LG = require('expo-linear-gradient');"), ['linear-gradient']);
    assert.deepEqual(
      findChecks("import Svg, {\n  LinearGradient as SvgGradient,\n  Stop,\n} from 'react-native-svg';"),
      ['linear-gradient'],
    );
  });

  it('ignores the allowed spellings', () => {
    const src = [
      "import { useTheme, type Tokens } from '@/lib/theme';",
      'const { tokens } = useTheme();',
      'const c = tokens.color.ink; // see issue #123, colour #FFF in wf.css',
      '// GradientButton and LinearGradient are gone',
      'const lightBlue = palette.lab;',
      "<Text>Lab (and more)</Text>",
    ].join('\n');
    assert.deepEqual(findOffences(src), []);
  });
});

describe('app/** and components/**', () => {
  it('scans a non-empty source tree', () => {
    const files = listSourceFiles(ROOT, ['app', 'components']);
    assert.ok(files.includes('app/(auth)/sign-in.tsx'), 'sign-in.tsx is scanned');
    assert.ok(!files.some((f) => f.includes('__tests__')), '__tests__ is skipped');
  });

  it('has no findings', () => {
    assert.deepEqual(scanTree(), []);
  });

  it('keeps redesign-fixmes.json empty: the audit fails on any row', () => {
    assert.deepEqual(JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')), []);
  });
});
