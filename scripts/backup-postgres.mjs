#!/usr/bin/env node
// Nightly Postgres backup for the self-hosted prod stack.
//
// Usage (from the repo root on the prod host):
//   pnpm prod:db:backup:nightly
//
// What it does, in order:
//   1. pg_dump (custom format) from the running `db` container of the vpt-prod
//      compose project into backups/vpt-prod-<UTC stamp>.dump.
//   2. Copies the dump to an S3-compatible bucket when BACKUP_S3_* is set, and
//      logs that the off-box copy was skipped when it is not.
//   3. Prunes dumps older than BACKUP_RETENTION_DAYS (default 30): local
//      nightly dumps, the deploy workflow's pre-migrate-*.dump files (each
//      deploy also keeps only the newest 10 of its own), and this script's own objects in the bucket.
//
// Config (from .env.prod at the repo root, or the environment; env wins):
//   BACKUP_DIR                    default <repo>/backups
//   BACKUP_RETENTION_DAYS         default 30
//   BACKUP_S3_ENDPOINT            e.g. https://<account>.r2.cloudflarestorage.com
//   BACKUP_S3_BUCKET
//   BACKUP_S3_ACCESS_KEY_ID
//   BACKUP_S3_SECRET_ACCESS_KEY
//   BACKUP_S3_REGION              default "auto" (R2); AWS needs the real region
//   BACKUP_S3_PREFIX              default "vpt-prod/"
//
// Exit codes: 0 ok. 1 the dump failed (nothing usable was written). 2 the dump
// is on disk but the off-box copy failed or is half-configured. 3 the dump (and
// copy, if configured) succeeded but pruning failed.
//
// Runbook, cron line and restore procedure: docs/specs/operations/backups.md

import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

export const DUMP_PREFIX = "vpt-prod-";
export const DEFAULT_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** First bytes of every pg_dump custom-format archive. */
const PGDUMP_MAGIC = "PGDMP";
const S3_KEYS = ["BACKUP_S3_ENDPOINT", "BACKUP_S3_BUCKET", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"];
const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");

function log(message) {
  console.log(`[backup] ${new Date().toISOString()} ${message}`);
}

/** Parse a dotenv-style file into an object. A missing file is an empty object. */
export function loadEnvFile(path) {
  const out = {};
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** UTC stamp used in dump names: 20261212T093000Z. */
export function utcStamp(date) {
  return date.toISOString().replace(/[-:]|\.\d{3}/g, "");
}

export function dumpFilename(date) {
  return `${DUMP_PREFIX}${utcStamp(date)}.dump`;
}

/** The time encoded in a nightly dump's name, or null if the name is not one of ours. */
export function parseDumpStamp(name) {
  const match = /^vpt-prod-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.dump$/.exec(name);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

/** Local files this script is allowed to prune: its own dumps and the deploy workflow's. */
export function isPrunableLocalDump(name) {
  return parseDumpStamp(name) !== null || /^pre-migrate-[\w.-]+\.dump(\.partial)?$/.test(name);
}

export function retentionDays(env) {
  const raw = env.BACKUP_RETENTION_DAYS;
  if (raw === undefined || raw === "") return DEFAULT_RETENTION_DAYS;
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 1) {
    throw new Error(`BACKUP_RETENTION_DAYS must be a number of days >= 1, got "${raw}"`);
  }
  return days;
}

/**
 * Off-box target from the environment. `null` when no BACKUP_S3_* target is
 * set (skip the copy); throws when only some of the required four are, so a
 * typo cannot silently turn off-box copies off.
 */
export function s3ConfigFromEnv(env) {
  const present = S3_KEYS.filter((key) => env[key]);
  if (present.length === 0) return null;
  if (present.length < S3_KEYS.length) {
    const missing = S3_KEYS.filter((key) => !env[key]);
    throw new Error(`off-box copy is half-configured: ${missing.join(", ")} not set`);
  }
  let prefix = env.BACKUP_S3_PREFIX ?? "vpt-prod/";
  if (prefix && !prefix.endsWith("/")) prefix += "/";
  return {
    endpoint: env.BACKUP_S3_ENDPOINT.replace(/\/+$/, ""),
    bucket: env.BACKUP_S3_BUCKET,
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID,
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY,
    region: env.BACKUP_S3_REGION || "auto",
    prefix,
  };
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

/**
 * AWS Signature Version 4 for one S3 request. Returns the headers to send
 * (the ones passed in, plus host-independent x-amz-* and Authorization).
 * Checked against the worked examples in the S3 API reference (see the test).
 */
export function signS3Request({ method, url, headers = {}, payloadHash, accessKeyId, secretAccessKey, region, now }) {
  const target = new URL(url);
  const amzDate = utcStamp(now);
  const dateStamp = amzDate.slice(0, 8);

  const signed = { host: target.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  for (const [name, value] of Object.entries(headers)) signed[name.toLowerCase()] = String(value).trim();
  const names = Object.keys(signed).sort();
  const canonicalHeaders = names.map((name) => `${name}:${signed[name]}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalQuery = [...target.searchParams]
    .map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(value)}`)
    .sort()
    .join("&");

  const canonicalRequest = [method, target.pathname, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");

  const { host: _host, ...sendable } = signed;
  return {
    ...sendable,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** Path-style object URL (works on R2, B2, MinIO and AWS regional endpoints). */
export function objectUrl(config, key) {
  const path = key.split("/").map(encodeRfc3986).join("/");
  return `${config.endpoint}/${encodeRfc3986(config.bucket)}/${path}`;
}

async function s3Fetch(config, { method, url, body, headers, fetchImpl, now }) {
  const payloadHash = body ? createHash("sha256").update(body).digest("hex") : EMPTY_SHA256;
  const signedHeaders = signS3Request({
    method,
    url,
    headers,
    payloadHash,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    now,
  });
  const res = await fetchImpl(url, { method, headers: signedHeaders, body });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`${method} ${new URL(url).pathname} returned ${res.status} ${detail}`.trim());
  }
  return res;
}

/** PUT one dump into the bucket. Returns the object key. */
export async function uploadDump(config, filePath, name, { fetchImpl = fetch, now = new Date() } = {}) {
  const key = `${config.prefix}${name}`;
  const body = await readFile(filePath);
  await s3Fetch(config, {
    method: "PUT",
    url: objectUrl(config, key),
    body,
    headers: { "content-type": "application/octet-stream" },
    fetchImpl,
    now,
  });
  return key;
}

/** Every object key under the configured prefix (follows ListObjectsV2 pagination). */
export async function listRemoteKeys(config, { fetchImpl = fetch, now = new Date() } = {}) {
  const keys = [];
  let token;
  do {
    const url = new URL(`${config.endpoint}/${encodeRfc3986(config.bucket)}`);
    url.searchParams.set("list-type", "2");
    url.searchParams.set("prefix", config.prefix);
    if (token) url.searchParams.set("continuation-token", token);
    const res = await s3Fetch(config, { method: "GET", url: url.href, fetchImpl, now });
    const xml = await res.text();
    for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(match[1]);
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
      ? /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1]
      : undefined;
  } while (token);
  return keys;
}

/**
 * Delete this script's own objects once their name is older than the cutoff.
 * Anything under the prefix that is not named like a nightly dump is left alone.
 */
export async function pruneRemote(config, { retention, fetchImpl = fetch, now = new Date() }) {
  const cutoff = now.getTime() - retention * DAY_MS;
  const removed = [];
  for (const key of await listRemoteKeys(config, { fetchImpl, now })) {
    if (!key.startsWith(config.prefix)) continue;
    const stamp = parseDumpStamp(key.slice(config.prefix.length));
    if (!stamp || stamp.getTime() >= cutoff) continue;
    await s3Fetch(config, { method: "DELETE", url: objectUrl(config, key), fetchImpl, now });
    removed.push(key);
  }
  return removed;
}

/** Delete local dumps (ours and pre-migrate) last written before the cutoff. */
export async function pruneLocal(dir, { retention, now = new Date() }) {
  const cutoff = now.getTime() - retention * DAY_MS;
  const removed = [];
  for (const name of await readdir(dir)) {
    if (!isPrunableLocalDump(name)) continue;
    const path = join(dir, name);
    const info = await stat(path);
    if (!info.isFile() || info.mtimeMs >= cutoff) continue;
    await rm(path);
    removed.push(name);
  }
  return removed.sort();
}

/** The pg_dump invocation, matching `pnpm prod:db:backup` (the pre-migrate dump). */
export function pgDumpCommand(envFile) {
  return {
    command: "docker",
    args: [
      "compose", "--env-file", envFile, "-f", "infra/docker-compose.prod.yml",
      "exec", "-T", "db",
      "pg_dump", "--format=custom", "--no-owner", "--no-acl", "-U", "postgres", "vacation_tracker",
    ],
  };
}

/** Stream a command's stdout into `dest`; reject on a non-zero exit. */
function runToFile({ command, args }, dest, cwd) {
  return new Promise((resolvePromise, reject) => {
    const out = createWriteStream(dest);
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.pipe(out);
    child.on("error", reject);
    out.on("error", reject);
    child.on("close", (code) => {
      out.end(() => (code === 0 ? resolvePromise() : reject(new Error(`${command} exited with code ${code}`))));
    });
  });
}

/** Throw unless `path` looks like a pg_dump custom-format archive. */
export async function assertLooksLikeDump(path) {
  const handle = await open(path, "r");
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(PGDUMP_MAGIC.length), 0, PGDUMP_MAGIC.length, 0);
    if (bytesRead < PGDUMP_MAGIC.length || buffer.toString("latin1") !== PGDUMP_MAGIC) {
      throw new Error("pg_dump output is empty or not a custom-format archive");
    }
  } finally {
    await handle.close();
  }
}

/**
 * Take the dump into `dir`. Writes to a .partial file first so a failed or
 * interrupted run never leaves something that looks like a good backup.
 */
export async function takeDump(dir, { now = new Date(), dump }) {
  await mkdir(dir, { recursive: true });
  const name = dumpFilename(now);
  const finalPath = join(dir, name);
  const partial = `${finalPath}.partial`;
  try {
    await dump(partial);
    await assertLooksLikeDump(partial);
    await rename(partial, finalPath);
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
  return { name, path: finalPath, bytes: (await stat(finalPath)).size };
}

/** One backup run. Returns the process exit code (see the header). */
export async function runBackup({ env, dir, now = new Date(), dump, fetchImpl = fetch, logLine = log }) {
  let retention;
  try {
    retention = retentionDays(env);
  } catch (err) {
    logLine(`FAILED: ${err.message}`);
    return 1;
  }

  let taken;
  try {
    taken = await takeDump(dir, { now, dump });
  } catch (err) {
    logLine(`FAILED: dump did not complete: ${err.message}`);
    return 1;
  }
  logLine(`dump written: ${taken.path} (${taken.bytes} bytes)`);

  let exitCode = 0;
  let s3 = null;
  try {
    s3 = s3ConfigFromEnv(env);
    if (s3) {
      const key = await uploadDump(s3, taken.path, taken.name, { fetchImpl, now });
      logLine(`off-box copy uploaded: ${s3.bucket}/${key}`);
    } else {
      logLine("off-box copy SKIPPED: BACKUP_S3_* is not set, so this dump exists only on this host");
    }
  } catch (err) {
    logLine(`FAILED: off-box copy: ${err.message}`);
    exitCode = 2;
    s3 = null; // don't prune a bucket we could not write to
  }

  try {
    const local = await pruneLocal(dir, { retention, now });
    logLine(`pruned ${local.length} local dump(s) older than ${retention} days${local.length ? `: ${local.join(", ")}` : ""}`);
    if (s3) {
      const remote = await pruneRemote(s3, { retention, fetchImpl, now });
      logLine(`pruned ${remote.length} off-box dump(s) older than ${retention} days`);
    }
  } catch (err) {
    logLine(`FAILED: prune: ${err.message}`);
    if (exitCode === 0) exitCode = 3;
  }

  logLine(exitCode === 0 ? "done" : `done with errors (exit ${exitCode})`);
  return exitCode;
}

async function main() {
  const envFile = join(REPO_ROOT, ".env.prod");
  const env = { ...loadEnvFile(envFile), ...process.env };
  const dir = env.BACKUP_DIR ? resolve(REPO_ROOT, env.BACKUP_DIR) : join(REPO_ROOT, "backups");
  return runBackup({
    env,
    dir,
    dump: (dest) => runToFile(pgDumpCommand(".env.prod"), dest, REPO_ROOT),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
