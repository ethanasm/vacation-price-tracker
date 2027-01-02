// The production builder copies apps/web and the workspace manifests, but no
// sibling sources. Check the files tsc actually resolved, including in tests.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const result = spawnSync(process.execPath, [tsc, "--noEmit", "--listFiles"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
  maxBuffer: 16 * 1024 * 1024,
});
if (result.error) throw result.error;

const lines = result.stdout.trimEnd().split(/\r?\n/);
const files = lines.filter(isAbsolute);
for (const line of lines) {
  if (!isAbsolute(line)) console.log(line);
}
if (result.status !== 0) process.exit(result.status ?? 1);
if (!files.length) throw new Error("TypeScript did not list its inputs");

const root = resolve("../..");
for (const file of files) {
  const path = relative(root, file);
  if (
    path.startsWith(`apps${sep}web${sep}`) ||
    path.startsWith(`node_modules${sep}`) ||
    path === "package.json"
  )
    continue;
  console.error(
    `Web image does not include ${path}. Keep imports inside apps/web.`,
  );
  process.exitCode = 1;
}
