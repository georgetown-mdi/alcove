#!/usr/bin/env node
//
// Tool-call index of the retro kit: one compact line per tool call and one per
// model request, over every session and agent of the transcript stores, so a
// scout counts calls, waits and tokens without parsing the transcripts again.
//
// Usage:
//   node tool-calls.mjs --cut ISO --end ISO --out-dir DIR [--jobs N]
//     [--exclude SESSION]... (--project NAME=DIR | --root NAME=DIR)...
//
// --project names one project directory of a store, --root a store's
// `projects` directory, every project directory under it read; NAME labels the
// store (host, container). --exclude leaves out every session whose id starts
// with SESSION, its agents included, and one that starts no session id is
// named on stdout. --jobs (default 5) is the number of worker threads; each
// writes one shard of the two outputs.
//
// Writes to --out-dir, replacing an earlier run's shards, N from 0:
//   tool-calls-N.jsonl      { store, session, agent, ts, ms, model, version,
//                           tool, input, background, error, outputChars }
//   model-requests-N.jsonl  { store, session, agent, ts, model, version, in,
//                           out, cacheRead, cache5m, cache1h, tools }
// `session` and `agent` are the ids sessions-enriched.json and agents.json
// give, `agent` null for the session's own calls. A file's lines are in one
// shard, and shards are in no order.
//
// Rules:
//   - A tool call or a request is in the window when cut <= its first entry's
//     timestamp < end. A file last modified before the cut is skipped.
//   - `ms` is the time from the call's entry to its result's, permission and
//     queueing included; `ms`, `error` and `outputChars` are null for a call
//     with no result in its file. `input` is the first 500 characters of the
//     call's command, file path, pattern, description, skill or query.
//   - Requests are counted by aggregate.mjs's streamed-message rule: one per
//     message.id in its file, with the last entry's usage and the largest
//     output count. `tools` is its number of tool calls. An entry with no
//     usage, or with model `<synthetic>`, is not a request.
//   - A file is read by itself: a call a resumed session copies is listed under
//     both sessions.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort, Worker, workerData } from "node:worker_threads";

import { agentFiles, fileLineBatches, usageVector } from "./aggregate.mjs";
import {
  parseFlags,
  parseInstant,
  parseStores,
  projectDirs,
  runWhenMain,
  UsageError,
} from "./args.mjs";

const USAGE =
  "Usage: node tool-calls.mjs --cut ISO --end ISO --out-dir DIR [--jobs N]\n" +
  "         [--exclude SESSION]... (--project NAME=DIR | --root NAME=DIR)...\n";

const INPUT_CHARS = 500;
const SHARD = /^(?:tool-calls|model-requests)-\d+\.jsonl$/;

/**
 * Parse the index step's arguments. Returns `{ ok: true, options }` or
 * `{ ok: false, message }`.
 */
export function parseArgs(argv) {
  const parsed = parseFlags(argv, {
    values: ["--cut", "--end", "--out-dir", "--jobs"],
    lists: ["--project", "--root", "--exclude"],
    required: ["--cut", "--end", "--out-dir"],
  });
  if (!parsed.ok) return parsed;
  if (parsed.positionals.length) {
    return { ok: false, message: `unexpected ${parsed.positionals[0]}` };
  }
  const { values: v, lists } = parsed;
  const cutMs = parseInstant(v["--cut"]);
  const endMs = parseInstant(v["--end"]);
  if (cutMs === null) return { ok: false, message: "--cut is not an ISO date" };
  if (endMs === null) return { ok: false, message: "--end is not an ISO date" };
  if (endMs <= cutMs) return { ok: false, message: "--end is not after --cut" };
  const { stores, message } = parseStores(lists);
  if (message) return { ok: false, message };
  const jobs = Number(v["--jobs"] ?? 5);
  if (!Number.isInteger(jobs) || jobs < 1) {
    return { ok: false, message: "--jobs is not a positive integer" };
  }
  return {
    ok: true,
    options: {
      cutMs,
      endMs,
      outDir: v["--out-dir"],
      jobs,
      exclude: lists["--exclude"],
      stores,
    },
  };
}

const inputOf = (i) =>
  String(
    i.command ??
      i.file_path ??
      i.pattern ??
      i.description ??
      i.skill ??
      i.query ??
      "",
  ).slice(0, INPUT_CHARS);

const outputChars = (content) =>
  (typeof content === "string" ? content : JSON.stringify(content ?? ""))
    .length;

/**
 * The window's calls and requests in one transcript: `{ calls, requests }`,
 * the rows of the two outputs, each beginning with the fields of `at`.
 */
export async function indexFile(file, at, { cutMs, endMs }) {
  const calls = new Map();
  const requests = new Map();
  const inWin = (ts) => Date.parse(ts) >= cutMs && Date.parse(ts) < endMs;
  const row = (e) => ({
    ...at,
    ts: e.timestamp,
    model: e.message.model ?? null,
    version: e.version ?? null,
  });
  const noteAssistant = (e, blocks) => {
    const u = e.message.usage;
    const id = e.message.id || e.uuid;
    if (u && e.message.model !== "<synthetic>") {
      const seen = requests.get(id);
      const v = usageVector(u);
      if (seen) Object.assign(seen, v, { out: Math.max(seen.out, v.out) });
      else requests.set(id, { ...row(e), ...v, tools: 0 });
    }
    for (const b of blocks) {
      if (b?.type !== "tool_use" || calls.has(b.id)) continue;
      calls.set(b.id, {
        ...row(e),
        ms: null,
        tool: b.name,
        input: inputOf(b.input ?? {}),
        background: !!b.input?.run_in_background,
        error: null,
        outputChars: null,
      });
      const request = requests.get(id);
      if (request) request.tools++;
    }
  };
  const noteResults = (e, blocks) => {
    for (const b of blocks) {
      if (b?.type !== "tool_result") continue;
      const call = calls.get(b.tool_use_id);
      if (!call || call.ms !== null) continue;
      call.ms = Date.parse(e.timestamp) - Date.parse(call.ts);
      call.error = !!b.is_error;
      call.outputChars = outputChars(b.content);
    }
  };
  for await (const lines of fileLineBatches(file)) {
    for (const line of lines) {
      if (!line.includes('"assistant"') && !line.includes('"tool_result"')) {
        continue;
      }
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (!e.message || !e.timestamp) continue;
      const blocks = Array.isArray(e.message.content) ? e.message.content : [];
      if (e.type === "assistant") noteAssistant(e, blocks);
      else if (e.type === "user") noteResults(e, blocks);
    }
  }
  const kept = (rows) => [...rows.values()].filter((r) => inWin(r.ts));
  return { calls: kept(calls), requests: kept(requests) };
}

/**
 * The transcripts `options` (as parseArgs returns them) selects: `{ files:
 * [{ file, bytes, at }], unmatched }`, `unmatched` the --exclude values that
 * start no session id.
 */
export function transcripts(options) {
  const files = [];
  const matched = new Set();
  const add = (file, at) => {
    const { mtimeMs, size } = fs.statSync(file);
    if (mtimeMs >= options.cutMs) files.push({ file, bytes: size, at });
  };
  for (const store of options.stores) {
    for (const dir of projectDirs(store)) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.endsWith(".jsonl")) continue;
        const session = path.basename(ent.name, ".jsonl");
        const hits = options.exclude.filter((x) => session.startsWith(x));
        for (const x of hits) matched.add(x);
        if (hits.length) continue;
        const at = { store: store.name, session, agent: null };
        add(path.join(dir, ent.name), at);
        for (const { f } of agentFiles(path.join(dir, session))) {
          add(f, { ...at, agent: path.basename(f, ".jsonl") });
        }
      }
    }
  }
  return { files, unmatched: options.exclude.filter((x) => !matched.has(x)) };
}

async function writeShard({ n, files, outDir, cutMs, endMs }) {
  const counts = { calls: 0, requests: 0 };
  const open = (name) =>
    fs.openSync(path.join(outDir, `${name}-${n}.jsonl`), "w");
  const out = { calls: open("tool-calls"), requests: open("model-requests") };
  for (const { file, at } of files) {
    const rows = await indexFile(file, at, { cutMs, endMs });
    for (const k of ["calls", "requests"]) {
      counts[k] += rows[k].length;
      fs.appendFileSync(
        out[k],
        rows[k].map((r) => JSON.stringify(r) + "\n").join(""),
      );
    }
  }
  fs.closeSync(out.calls);
  fs.closeSync(out.requests);
  return counts;
}

function runWorker(shard) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), {
      workerData: { toolCallShard: shard },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
  });
}

/**
 * Write the index over `options` (as parseArgs returns them). Returns the
 * files read and the calls and requests written, with `unmatched`.
 */
export async function toolCalls(options) {
  const { files, unmatched } = transcripts(options);
  fs.mkdirSync(options.outDir, { recursive: true });
  for (const name of fs.readdirSync(options.outDir)) {
    if (SHARD.test(name)) fs.rmSync(path.join(options.outDir, name));
  }
  const shards = Array.from({ length: options.jobs }, (_, n) => ({
    n,
    bytes: 0,
    files: [],
    outDir: options.outDir,
    cutMs: options.cutMs,
    endMs: options.endMs,
  }));
  for (const f of files.sort((a, b) => b.bytes - a.bytes)) {
    const least = shards.reduce((m, s) => (s.bytes < m.bytes ? s : m));
    least.bytes += f.bytes;
    least.files.push(f);
  }
  const counts = await Promise.all(
    shards.filter((s) => s.files.length).map(runWorker),
  );
  const total = (k) => counts.reduce((t, c) => t + c[k], 0);
  return {
    files: files.length,
    calls: total("calls"),
    requests: total("requests"),
    unmatched,
  };
}

async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) throw new UsageError(parsed.message);
  const { options } = parsed;
  const r = await toolCalls(options);
  console.log(
    `${r.calls} tool calls and ${r.requests} model requests in ${r.files} ` +
      `transcripts -> ${options.outDir}`,
  );
  for (const x of r.unmatched) {
    console.log(`no session has an id starting ${x}`);
  }
}

if (workerData?.toolCallShard) {
  parentPort.postMessage(await writeShard(workerData.toolCallShard));
} else runWhenMain(import.meta.url, USAGE, main);
