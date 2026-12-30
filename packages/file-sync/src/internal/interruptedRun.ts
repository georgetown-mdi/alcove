// Clears the folder of a run this party started and never closed, so that a
// new run in the same folder meets the partner rather than that run's files.
// Specified in docs/spec/FILE_SYNC_RUN.md, Clearing an interrupted run.

import {
  MESSAGE_HEADER_BYTES,
  MESSAGE_TYPE_OBJECT,
  serializeFileSyncMessageHeader,
} from "@alcove/connection/fileSyncFraming";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { v4 as uuidv4 } from "uuid";

import {
  LOCK_SUFFIX,
  ackMarkerName,
  isAbortMarkerName,
  isMessageName,
  isProtocolGrammarName,
  isProtocolTempName,
  parseSizedControlName,
  parseTimestampedMessageNNN,
  peerIdFromControlName,
} from "../fileSyncNames.ts";
import { messageFilename } from "../fileSyncMessageLoop.ts";
import { joinFileSyncPath } from "./fileSyncPath.ts";
import { renameOwnTemp } from "./fileSyncWrite.ts";

import type { FileTransportClient } from "../fileSyncConnection.ts";
import type { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";

/** A run of this party's that ended without closing its connection. */
export interface InterruptedRun {
  /** The id that run wrote its files under. */
  id: string;
  /** Whether that run is known to have met the partner. */
  partnerArrived: boolean;
  /** The message that ends the partner's run, which its key exchange reads as
   * this party's abort. */
  stopMessage: object;
}

/**
 * What clearing found: `partner-stopped` where a partner bound to the
 * interrupted run read the stop message; `cleared` in every other case.
 */
export type InterruptedRunOutcome = "partner-stopped" | "cleared";

/** @internal */
export interface InterruptedRunDeps {
  client: FileTransportClient;
  inboundPath: string;
  outboundPath: string;
  options: {
    retainFiles: boolean;
    pollingFrequency: number;
    timestampInFilename: boolean;
    writeWithoutRenaming?: boolean;
  };
  /** Bounds the wait for the partner to read the stop message, and in delete
   * mode again the wait for its files to go. */
  partnerReadMs: number;
  log: ReturnType<typeof getLoggerForVerbosity>;
  signal: AbortSignal;
  wait: (ms: number) => Promise<void>;
}

const stemOf = (name: string): string => name.slice(0, -".json".length);

/** @internal */
export async function clearInterruptedRun(
  deps: InterruptedRunDeps,
  run: InterruptedRun,
): Promise<InterruptedRunOutcome> {
  return deps.options.retainFiles
    ? clearRetained(deps, run)
    : clearDeleting(deps, run);
}

const namesIn = async (
  deps: InterruptedRunDeps,
  path: string,
): Promise<string[]> => {
  deps.signal.throwIfAborted();
  return (await deps.client.list(path)).map((file) => file.name);
};

async function publish(
  deps: InterruptedRunDeps,
  name: string,
  body: Buffer,
): Promise<void> {
  const { client, outboundPath, options } = deps;
  const finalPath = joinFileSyncPath(outboundPath, name);
  const write = async (path: string): Promise<void> => {
    await client.put(body, path, { flags: "w", encoding: null });
  };
  if (options.writeWithoutRenaming === true) return write(finalPath);
  const tempPath = joinFileSyncPath(outboundPath, `temp-${uuidv4()}.tmp`);
  try {
    await write(tempPath);
    await renameOwnTemp(client, tempPath, finalPath, name);
  } catch (err) {
    await client.safeDelete(tempPath);
    throw err;
  }
}

async function publishStop(
  deps: InterruptedRunDeps,
  run: InterruptedRun,
  seq: number,
): Promise<string> {
  const payload = Buffer.from(JSON.stringify(run.stopMessage));
  const name = messageFilename({
    id: run.id,
    timestampInFilename: deps.options.timestampInFilename,
    byteCount: MESSAGE_HEADER_BYTES + payload.length,
    seq,
    ts: Date.now(),
  });
  await publish(
    deps,
    name,
    Buffer.concat([
      serializeFileSyncMessageHeader(MESSAGE_TYPE_OBJECT, seq),
      payload,
    ]),
  );
  deps.log.debug(
    `wrote ${redactAndSanitizeForDisplay(name)} to end the partner's run`,
  );
  return name;
}

// Retain mode deletes nothing. A hello nobody answered is acknowledged by its
// own writer, and every start-up scan then ignores it. A partner that answered
// it is sent the stop message as the interrupted run's next message.
async function clearRetained(
  deps: InterruptedRunDeps,
  run: InterruptedRun,
): Promise<InterruptedRunOutcome> {
  const own = await namesIn(deps, deps.outboundPath);
  const hello = own.find(
    (name) => peerIdFromControlName(name, "hello") === run.id,
  );
  if (hello === undefined) return "cleared";
  const inbound =
    deps.inboundPath === deps.outboundPath
      ? own
      : await namesIn(deps, deps.inboundPath);
  const ownAck = ackMarkerName(run.id, stemOf(hello));
  const answerSuffix = `-${stemOf(hello)}-ack.json`;
  const answer = inbound.find(
    (name) =>
      name !== ownAck &&
      name.endsWith(answerSuffix) &&
      name.length > answerSuffix.length,
  );
  if (answer === undefined) {
    if (!own.includes(ownAck)) await publish(deps, ownAck, Buffer.alloc(0));
    return "cleared";
  }
  const partnerId = answer.slice(0, -answerSuffix.length);
  const partnerHello = inbound.find(
    (name) => peerIdFromControlName(name, "hello") === partnerId,
  );
  if (partnerHello !== undefined) {
    const helloAck = ackMarkerName(run.id, stemOf(partnerHello));
    if (!own.includes(helloAck)) await publish(deps, helloAck, Buffer.alloc(0));
  }
  const sent = own
    .filter((name) => name.startsWith(`${run.id}-`) && isMessageName(name))
    .map((name) => parseTimestampedMessageNNN(name) ?? -1);
  const stop = await publishStop(deps, run, Math.max(-1, ...sent) + 1);
  return (await acknowledgeStoppedPartner(deps, run, partnerId, stop))
    ? "partner-stopped"
    : "cleared";
}

// A partner that reads the stop message answers with an abort of its own, which
// it writes only once its previous message is acknowledged: unacknowledged, its
// run would wait out its whole inactivity limit. Every bound partner has
// written a message by then, so one is waited for. True once the partner read
// the stop message, false where it did not within the bound.
async function acknowledgeStoppedPartner(
  deps: InterruptedRunDeps,
  run: InterruptedRun,
  partnerId: string,
  stop: string,
): Promise<boolean> {
  const stopAck = ackMarkerName(partnerId, stemOf(stop));
  const own = new Set(await namesIn(deps, deps.outboundPath));
  const until = Date.now() + deps.partnerReadMs;
  let read = false;
  do {
    const inbound = await namesIn(deps, deps.inboundPath);
    read ||= inbound.includes(stopAck);
    const messages = inbound.filter(
      (name) => name.startsWith(`${partnerId}-`) && isMessageName(name),
    );
    for (const name of messages) {
      const ack = ackMarkerName(run.id, stemOf(name));
      if (own.has(ack)) continue;
      await publish(deps, ack, Buffer.alloc(0));
      own.add(ack);
    }
    if (read && messages.length > 0) return true;
    await deps.wait(deps.options.pollingFrequency);
  } while (Date.now() < until);
  return read;
}

// Delete mode. A hello standing alone met nobody and is deleted. Otherwise a
// partner may be bound to the interrupted run, and only its read of the stop
// message, which deletes the file, tells one that is from one that is not.
async function clearDeleting(
  deps: InterruptedRunDeps,
  run: InterruptedRun,
): Promise<InterruptedRunOutcome> {
  const { client, inboundPath: path } = deps;
  const at = (name: string) => joinFileSyncPath(path, name);
  const isOwn = (name: string): boolean =>
    isProtocolGrammarName(name) &&
    (name.startsWith(`${run.id}-`) ||
      name.endsWith(`-${run.id}${LOCK_SUFFIX}`));
  const isPartners = (name: string): boolean =>
    isProtocolGrammarName(name) &&
    !isProtocolTempName(name) &&
    !isAbortMarkerName(name) &&
    !isOwn(name);

  let listed = await namesIn(deps, path);
  while (!run.partnerArrived && !listed.some(isPartners)) {
    const own = listed.filter(isOwn);
    if (own.length === 0) return "cleared";
    const [hello] = own;
    if (own.length > 1 || parseSizedControlName(hello)?.type !== "hello") break;
    try {
      await client.delete(at(hello));
      return "cleared";
    } catch (err) {
      // A partner that joined since the listing deletes the hello itself.
      listed = await namesIn(deps, path);
      if (listed.includes(hello)) throw err;
    }
  }

  for (const name of listed)
    if (isOwn(name) && isMessageName(name)) await client.safeDelete(at(name));
  const stop = await publishStop(deps, run, 0);
  let stopped = false;
  try {
    const seen = new Set(listed);
    const readBy = Date.now() + deps.partnerReadMs;
    while (!stopped && Date.now() < readBy) {
      await deps.wait(deps.options.pollingFrequency);
      listed = await namesIn(deps, path);
      stopped = !listed.includes(stop);
      if (!stopped) listed.forEach((name) => seen.add(name));
    }
    if (stopped) await drainStoppedPartner(deps, listed, seen, isPartners);
  } finally {
    // The partner's run reads the hello and the lock before the stop message,
    // so they go only once the wait for that read is over.
    const left = await client.list(path).catch(() => []);
    for (const { name } of left)
      if (isOwn(name) && !isAbortMarkerName(name))
        await client.safeDelete(at(name));
  }
  return stopped ? "partner-stopped" : "cleared";
}

// A stopped partner closes its connection only once its last message is read,
// and then deletes its own files. Its messages are deleted unread here, since
// no run is left to read them. A hello first listed after it stopped is a new
// run's.
async function drainStoppedPartner(
  deps: InterruptedRunDeps,
  first: string[],
  seenBefore: ReadonlySet<string>,
  isPartners: (name: string) => boolean,
): Promise<void> {
  const until = Date.now() + deps.partnerReadMs;
  let listed = first;
  while (Date.now() < until) {
    const left = listed.filter(
      (name) =>
        isPartners(name) &&
        (peerIdFromControlName(name, "hello") === undefined ||
          seenBefore.has(name)),
    );
    if (left.length === 0) return;
    for (const name of left)
      if (isMessageName(name))
        await deps.client.safeDelete(joinFileSyncPath(deps.inboundPath, name));
    await deps.wait(deps.options.pollingFrequency);
    listed = await namesIn(deps, deps.inboundPath);
  }
}
