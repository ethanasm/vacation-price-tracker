import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const lockfile = (mobile, web = "1.0.0", core = "58.0.0") =>
	`importers:\n\n  apps/mobile:\n    dependencies:\n      expo:\n        version: ${mobile}\n\n  apps/web:\n    dependencies:\n      next:\n        version: ${web}\n\npackages:\n\n  '@opentelemetry/exporter@${web}':\n    resolution: {}\n\n  expo-modules-core@${core}:\n    resolution: {}\n\nsnapshots:\n\n  next@${web}: {}\n`;
const eas = (channel, track = "internal") =>
	JSON.stringify({ build: { production: { channel } }, submit: { production: { track } } });

/** A repo whose main holds version 1.0.0, tagged unless `tag` is false. */
function withRepo(run, { tag = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "guard-"));
	const git = (...args) =>
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
			cwd: dir,
			stdio: "pipe",
		});
	const commit = (path, content, { onMain = true } = {}) => {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), content);
		git("add", "-A");
		git("commit", "-qm", path);
		if (onMain) git("update-ref", "refs/remotes/origin/main", "HEAD");
	};
	const guard = () => {
		const result = spawnSync("bash", ["scripts/mobile-production-guard.sh"], { cwd: dir, encoding: "utf8" });
		return { ok: result.status === 0, output: result.stdout + result.stderr };
	};
	try {
		git("init", "-q");
		for (const name of ["mobile-production-guard.sh", "mobile-native-paths.txt", "bump-mobile-version.mjs"]) {
			cpSync(join(SCRIPTS, name), join(dir, "scripts", name));
		}
		commit("apps/mobile/eas.json", eas("production"));
		commit("pnpm-lock.yaml", lockfile("58.0.0"));
		commit("apps/mobile/app.config.ts", 'const config = {\n  version: "1.0.0",\n};\n');
		if (tag) git("tag", "mobile-v1.0.0");
		run({ commit, guard });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("passes on the tagged build and after changes that don't reach the binary", () => {
	withRepo(({ commit, guard }) => {
		assert.ok(guard().ok);
		commit("apps/mobile/app/index.tsx", "export {};");
		commit("apps/mobile/plugins/__tests__/plugin.test.ts", "export {};");
		commit("apps/mobile/eas.json", eas("production", "production"));
		commit("pnpm-lock.yaml", lockfile("58.0.0", "2.0.0"));
		const { ok, output } = guard();
		assert.ok(ok, output);
	});
});

for (const [path, content, note] of [
	["apps/mobile/package.json", "{}"],
	["apps/mobile/plugins/with-thing.ts", "export {};"],
	["apps/mobile/assets/icon.png", "png"],
	["apps/mobile/eas.json", eas("preview")],
	["pnpm-lock.yaml", lockfile("58.0.1")],
	["pnpm-lock.yaml", lockfile("58.0.0", "1.0.0", "58.0.1"), "a native package pulled in by another"],
]) {
	test(`refuses a change to ${path}${note ? ` (${note})` : ""} since the tag`, () => {
		withRepo(({ commit, guard }) => {
			commit(path, content);
			const { ok, output } = guard();
			assert.equal(ok, false);
			assert.match(output, /Native files changed since mobile-v1\.0\.0/);
			assert.ok(output.includes(path), output);
		});
	});
}

test("refuses a version testers never had", () => {
	withRepo(({ guard }) => {
		const { ok, output } = guard();
		assert.equal(ok, false);
		assert.match(output, /No mobile-v1\.0\.0 tag/);
	}, { tag: false });
});

test("refuses a commit that is not on main", () => {
	withRepo(({ commit, guard }) => {
		commit("apps/mobile/app/index.tsx", "export {};", { onMain: false });
		const { ok, output } = guard();
		assert.equal(ok, false);
		assert.match(output, /not on main/);
	});
});
