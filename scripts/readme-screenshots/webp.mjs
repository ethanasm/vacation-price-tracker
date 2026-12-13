// Converts the README capture PNGs to WebP: node webp.mjs <png-dir> <out-dir>.
// Web shots are scaled to 1600px wide and phone shots to 600px, which keeps
// them sharp on a retina README without bloating the repo.
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// sharp isn't a direct dependency: it resolves through Next, which ships it
// for image optimization. Resolve it from apps/web so that copy is found.
const require = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const sharp = require("sharp");

const [pngDir, outDir] = process.argv.slice(2);
if (!pngDir || !outDir) throw new Error("usage: node webp.mjs <png-dir> <out-dir>");
mkdirSync(outDir, { recursive: true });

const files = readdirSync(pngDir).filter((f) => f.endsWith(".png")).sort();
if (files.length === 0) throw new Error(`no PNGs in ${pngDir}`);
for (const file of files) {
  const width = file.startsWith("mobile-") ? 600 : 1600;
  const out = path.join(outDir, file.replace(/\.png$/, ".webp"));
  await sharp(path.join(pngDir, file)).resize({ width }).webp({ quality: 82 }).toFile(out);
  process.stdout.write(`${path.basename(out)}  ${Math.round(statSync(out).size / 1024)} KB\n`);
}
