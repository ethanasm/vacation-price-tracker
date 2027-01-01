import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  dumpFilename,
  isPrunableLocalDump,
  listRemoteKeys,
  loadEnvFile,
  objectUrl,
  parseDumpStamp,
  pgDumpCommand,
  pruneLocal,
  pruneRemote,
  retentionDays,
  runBackup,
  s3ConfigFromEnv,
  signS3Request,
  takeDump,
  uploadDump,
} from "../backup-postgres.mjs";

const NOW = new Date("2026-12-12T09:30:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const S3_ENV = {
  BACKUP_S3_ENDPOINT: "https://s3.test/",
  BACKUP_S3_BUCKET: "bucket",
  BACKUP_S3_ACCESS_KEY_ID: "key-id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
};

let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vpt-backup-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A stand-in for pg_dump that writes a plausible custom-format header. */
const fakeDump = async (dest) => writeFile(dest, "PGDMP fake archive");

async function touch(name, ageDays) {
  const path = join(dir, name);
  await writeFile(path, "PGDMP old");
  const when = new Date(NOW.getTime() - ageDays * DAY_MS);
  await utimes(path, when, when);
}

/** fetch double: records requests, answers from a queue of [status, body]. */
function fakeFetch(responses = []) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    const [status, body] = responses.shift() ?? [200, ""];
    return new Response(status === 204 ? null : body, { status });
  };
  return { calls, impl };
}

describe("dump names", () => {
  it("stamps the name with the UTC time and parses it back", () => {
    assert.equal(dumpFilename(NOW), "vpt-prod-20261212T093000Z.dump");
    assert.equal(parseDumpStamp("vpt-prod-20261212T093000Z.dump").toISOString(), NOW.toISOString());
  });

  it("does not recognise other files as nightly dumps", () => {
    for (const name of ["pre-migrate-abc123.dump", "vpt-prod-20261212.dump", "vpt-prod-20261212T093000Z.dump.partial", "notes.txt"]) {
      assert.equal(parseDumpStamp(name), null, name);
    }
  });

  it("prunes only nightly and pre-migrate dumps", () => {
    assert.equal(isPrunableLocalDump("vpt-prod-20261212T093000Z.dump"), true);
    assert.equal(isPrunableLocalDump("pre-migrate-0a1b2c3d.dump"), true);
    assert.equal(isPrunableLocalDump("pre-migrate-20261212T093000Z.dump"), true);
    // A cut-off one holds user data too.
    assert.equal(isPrunableLocalDump("pre-migrate-0a1b2c3d.dump.partial"), true);
    assert.equal(isPrunableLocalDump("manual-export.dump"), false);
    assert.equal(isPrunableLocalDump("vpt-prod-20261212T093000Z.dump.partial"), false);
  });
});

describe("config", () => {
  it("reads a dotenv file and tolerates a missing one", async () => {
    const path = join(dir, ".env.prod");
    await writeFile(path, '# comment\nA=1\nB="two words"\nC=\'x\'\nnot a pair\n\nD=a=b\n');
    assert.deepEqual(loadEnvFile(path), { A: "1", B: "two words", C: "x", D: "a=b" });
    assert.deepEqual(loadEnvFile(join(dir, "absent")), {});
  });

  it("defaults retention to 30 days and rejects nonsense", () => {
    assert.equal(retentionDays({}), 30);
    assert.equal(retentionDays({ BACKUP_RETENTION_DAYS: "" }), 30);
    assert.equal(retentionDays({ BACKUP_RETENTION_DAYS: "7" }), 7);
    assert.throws(() => retentionDays({ BACKUP_RETENTION_DAYS: "0" }), /BACKUP_RETENTION_DAYS/);
    assert.throws(() => retentionDays({ BACKUP_RETENTION_DAYS: "soon" }), /BACKUP_RETENTION_DAYS/);
  });

  it("has no off-box target when BACKUP_S3_* is unset or blank", () => {
    assert.equal(s3ConfigFromEnv({}), null);
    assert.equal(s3ConfigFromEnv({ BACKUP_S3_BUCKET: "", BACKUP_S3_ENDPOINT: "" }), null);
  });

  it("refuses a half-configured target and names what is missing", () => {
    assert.throws(
      () => s3ConfigFromEnv({ BACKUP_S3_BUCKET: "b", BACKUP_S3_ENDPOINT: "https://s3.test" }),
      /half-configured: BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY not set/,
    );
  });

  it("normalises the endpoint, prefix and region", () => {
    assert.deepEqual(s3ConfigFromEnv(S3_ENV), {
      endpoint: "https://s3.test",
      bucket: "bucket",
      accessKeyId: "key-id",
      secretAccessKey: "secret",
      region: "auto",
      prefix: "vpt-prod/",
    });
    const custom = s3ConfigFromEnv({ ...S3_ENV, BACKUP_S3_PREFIX: "db", BACKUP_S3_REGION: "eu-west-1" });
    assert.equal(custom.prefix, "db/");
    assert.equal(custom.region, "eu-west-1");
    assert.equal(s3ConfigFromEnv({ ...S3_ENV, BACKUP_S3_PREFIX: "" }).prefix, "");
  });

  it("dumps the same way the pre-migrate backup does", () => {
    const { command, args } = pgDumpCommand(".env.prod");
    assert.equal(command, "docker");
    assert.deepEqual(args.slice(0, 8), ["compose", "--env-file", ".env.prod", "-f", "infra/docker-compose.prod.yml", "exec", "-T", "db"]);
    assert.ok(args.includes("--format=custom"));
    assert.equal(args.at(-1), "vacation_tracker");
  });
});

// The worked examples from the Amazon S3 API reference, "Signature Calculations
// for the Authorization Header: Transferring Payload in a Single Chunk".
describe("signS3Request", () => {
  const aws = {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    now: new Date("2013-05-24T00:00:00Z"),
  };
  const emptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

  it("matches the documented GET Object signature", () => {
    const headers = signS3Request({
      ...aws,
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      headers: { Range: "bytes=0-9" },
      payloadHash: emptyHash,
    });
    assert.equal(
      headers.authorization,
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    assert.equal(headers["x-amz-date"], "20130524T000000Z");
    assert.equal(headers.host, undefined, "fetch sets Host itself");
  });

  it("matches the documented list-objects signature (query string)", () => {
    const headers = signS3Request({
      ...aws,
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J",
      payloadHash: emptyHash,
    });
    assert.match(headers.authorization, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
  });
});

describe("off-box copy", () => {
  const config = s3ConfigFromEnv(S3_ENV);

  it("builds path-style object URLs", () => {
    assert.equal(objectUrl(config, "vpt-prod/a b.dump"), "https://s3.test/bucket/vpt-prod/a%20b.dump");
  });

  it("PUTs the dump bytes, signed, under the prefix", async () => {
    const file = join(dir, "x.dump");
    await writeFile(file, "PGDMP bytes");
    const { calls, impl } = fakeFetch();
    const key = await uploadDump(config, file, "vpt-prod-20261212T093000Z.dump", { fetchImpl: impl, now: NOW });

    assert.equal(key, "vpt-prod/vpt-prod-20261212T093000Z.dump");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "PUT");
    assert.equal(calls[0].url, "https://s3.test/bucket/vpt-prod/vpt-prod-20261212T093000Z.dump");
    assert.equal(calls[0].body.toString(), "PGDMP bytes");
    assert.match(calls[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=key-id\/20261212\/auto\/s3\/aws4_request/);
  });

  it("surfaces a rejected upload with the status", async () => {
    const file = join(dir, "x.dump");
    await writeFile(file, "PGDMP bytes");
    const { impl } = fakeFetch([[403, "<Error><Code>AccessDenied</Code></Error>"]]);
    await assert.rejects(() => uploadDump(config, file, "x.dump", { fetchImpl: impl, now: NOW }), /returned 403 .*AccessDenied/);
  });

  it("follows list pagination", async () => {
    const { calls, impl } = fakeFetch([
      [200, "<ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>vpt-prod/a</Key></Contents><NextContinuationToken>tok/1=</NextContinuationToken></ListBucketResult>"],
      [200, "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>vpt-prod/b</Key></Contents></ListBucketResult>"],
    ]);
    assert.deepEqual(await listRemoteKeys(config, { fetchImpl: impl, now: NOW }), ["vpt-prod/a", "vpt-prod/b"]);
    assert.equal(new URL(calls[0].url).searchParams.get("prefix"), "vpt-prod/");
    assert.equal(new URL(calls[1].url).searchParams.get("continuation-token"), "tok/1=");
  });

  it("deletes only its own dumps past retention", async () => {
    const listing = [
      "vpt-prod/vpt-prod-20261101T093000Z.dump", // 41 days old: delete
      "vpt-prod/vpt-prod-20261120T093000Z.dump", // 22 days old: keep
      "vpt-prod/vpt-prod-20261212T093000Z.dump", // tonight: keep
      "vpt-prod/someone-elses-file.dump", // not ours: keep
      "other/vpt-prod-20200101T000000Z.dump", // outside the prefix: keep
    ]
      .map((key) => `<Contents><Key>${key}</Key></Contents>`)
      .join("");
    const { calls, impl } = fakeFetch([[200, `<ListBucketResult>${listing}</ListBucketResult>`]]);

    const removed = await pruneRemote(config, { retention: 30, fetchImpl: impl, now: NOW });

    assert.deepEqual(removed, ["vpt-prod/vpt-prod-20261101T093000Z.dump"]);
    const deletes = calls.filter((call) => call.method === "DELETE");
    assert.deepEqual(deletes.map((call) => call.url), ["https://s3.test/bucket/vpt-prod/vpt-prod-20261101T093000Z.dump"]);
  });
});

describe("pruneLocal", () => {
  it("removes nightly and pre-migrate dumps past retention, and nothing else", async () => {
    await touch("vpt-prod-20261101T093000Z.dump", 41);
    await touch("vpt-prod-20261120T093000Z.dump", 22);
    await touch("pre-migrate-0a1b2c3d.dump", 90);
    await touch("pre-migrate-ffffffff.dump", 2);
    await touch("manual-export.dump", 400);
    await touch("README.txt", 400);

    const removed = await pruneLocal(dir, { retention: 30, now: NOW });

    assert.deepEqual(removed, ["pre-migrate-0a1b2c3d.dump", "vpt-prod-20261101T093000Z.dump"]);
    assert.deepEqual((await readdir(dir)).sort(), [
      "README.txt",
      "manual-export.dump",
      "pre-migrate-ffffffff.dump",
      "vpt-prod-20261120T093000Z.dump",
    ]);
  });
});

describe("takeDump", () => {
  it("writes the dated dump and leaves no partial file", async () => {
    const taken = await takeDump(dir, { now: NOW, dump: fakeDump });
    assert.equal(taken.name, "vpt-prod-20261212T093000Z.dump");
    assert.equal(taken.bytes, "PGDMP fake archive".length);
    assert.deepEqual(await readdir(dir), ["vpt-prod-20261212T093000Z.dump"]);
  });

  it("creates the backup directory", async () => {
    const nested = join(dir, "backups");
    await takeDump(nested, { now: NOW, dump: fakeDump });
    assert.deepEqual(await readdir(nested), ["vpt-prod-20261212T093000Z.dump"]);
  });

  it("keeps nothing when pg_dump fails", async () => {
    const failing = async (dest) => {
      await writeFile(dest, "PGDMP half");
      throw new Error("docker exited with code 1");
    };
    await assert.rejects(() => takeDump(dir, { now: NOW, dump: failing }), /exited with code 1/);
    assert.deepEqual(await readdir(dir), []);
  });

  it("rejects output that is not a pg_dump archive", async () => {
    for (const bogus of ["", "PG", "error: database does not exist"]) {
      await assert.rejects(
        () => takeDump(dir, { now: NOW, dump: (dest) => writeFile(dest, bogus) }),
        /empty or not a custom-format archive/,
      );
    }
    assert.deepEqual(await readdir(dir), []);
  });
});

describe("runBackup", () => {
  const run = async (overrides = {}) => {
    const lines = [];
    const code = await runBackup({ env: {}, dir, now: NOW, dump: fakeDump, logLine: (line) => lines.push(line), ...overrides });
    return { code, lines };
  };

  it("dumps, says the off-box copy was skipped, and prunes", async () => {
    await touch("vpt-prod-20261101T093000Z.dump", 41);
    const { impl, calls } = fakeFetch();

    const { code, lines } = await run({ fetchImpl: impl });

    assert.equal(code, 0);
    assert.deepEqual(await readdir(dir), ["vpt-prod-20261212T093000Z.dump"]);
    assert.ok(lines.some((line) => /off-box copy SKIPPED: BACKUP_S3_\* is not set/.test(line)), lines.join("\n"));
    assert.ok(lines.some((line) => /pruned 1 local dump\(s\) older than 30 days: vpt-prod-20261101T093000Z\.dump/.test(line)));
    assert.equal(calls.length, 0, "no network without a target");
  });

  it("uploads and prunes the bucket when a target is configured", async () => {
    const { impl, calls } = fakeFetch([
      [200, ""],
      [200, "<ListBucketResult><Contents><Key>vpt-prod/vpt-prod-20261101T093000Z.dump</Key></Contents></ListBucketResult>"],
      [204, ""],
    ]);

    const { code, lines } = await run({ env: S3_ENV, fetchImpl: impl });

    assert.equal(code, 0);
    assert.deepEqual(calls.map((call) => call.method), ["PUT", "GET", "DELETE"]);
    assert.equal((await readFile(join(dir, "vpt-prod-20261212T093000Z.dump"))).toString(), calls[0].body.toString());
    assert.ok(lines.some((line) => line.includes("off-box copy uploaded: bucket/vpt-prod/vpt-prod-20261212T093000Z.dump")));
    assert.ok(lines.some((line) => line.includes("pruned 1 off-box dump(s)")));
  });

  it("exits 1 and writes nothing when the dump fails", async () => {
    const { code, lines } = await run({ dump: async () => { throw new Error("no such container"); } });
    assert.equal(code, 1);
    assert.deepEqual(await readdir(dir), []);
    assert.ok(lines.some((line) => /FAILED: dump did not complete: no such container/.test(line)));
  });

  it("exits 1 on a bad retention setting before touching anything", async () => {
    const { code } = await run({ env: { BACKUP_RETENTION_DAYS: "-1" } });
    assert.equal(code, 1);
    assert.deepEqual(await readdir(dir), []);
  });

  it("exits 2 but keeps the local dump when the upload fails, and leaves the bucket alone", async () => {
    await touch("vpt-prod-20261101T093000Z.dump", 41);
    const { impl, calls } = fakeFetch([[500, "boom"]]);

    const { code, lines } = await run({ env: S3_ENV, fetchImpl: impl });

    assert.equal(code, 2);
    assert.deepEqual(await readdir(dir), ["vpt-prod-20261212T093000Z.dump"], "local prune still ran");
    assert.equal(calls.length, 1, "no list/delete after a failed upload");
    assert.ok(lines.some((line) => /FAILED: off-box copy: PUT .* returned 500/.test(line)));
  });

  it("exits 2 when the target is half-configured", async () => {
    const { code, lines } = await run({ env: { BACKUP_S3_BUCKET: "bucket" } });
    assert.equal(code, 2);
    assert.ok(lines.some((line) => line.includes("half-configured")));
    assert.deepEqual(await readdir(dir), ["vpt-prod-20261212T093000Z.dump"]);
  });

  it("exits 3 when only the prune fails", async () => {
    const { impl } = fakeFetch([[200, ""], [503, "slow down"]]);
    const { code, lines } = await run({ env: S3_ENV, fetchImpl: impl });
    assert.equal(code, 3);
    assert.ok(lines.some((line) => /FAILED: prune: GET .* returned 503/.test(line)));
  });
});
