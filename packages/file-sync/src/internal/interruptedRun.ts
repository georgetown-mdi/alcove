// Clears the folder of a run this party started and never closed, so that a
// new run in the same folder meets the partner rather than that run's files.
// Specified in docs/spec/FILE_SYNC_RUN.md, Clearing an interrupted run.

import {
  MESSAGE_HEADER_BYTES,
  MESSAGE_TYPE_OBJECT,
  serializeFileSyncMessageHeader,
} from "@alcove/connection/fileSyncFraming";
import { UsageError, markStatesItsOwnNextStep } from "@alcove/errors/errors";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { v4 as uuidv4 } from "uuid";

import {
  LOCK_SUFFIX,
  ackMarkerName,
  isAbortMarkerName,
  isProtocolGrammarName,
  parseSizedControlName,
  parseTimestampedMessageNNN,
  peerIdFromControlName,
} from "../fileSyncNames.ts";
import { messageFilename } from "../fileSyncMessageLoop.ts";
import { joinFileSyncPath } from "./fileSyncPath.ts";
import { renameOwnControlTemp } from "./fileSyncWrite.ts";

import type { FileTransportClient } from "../fileSyncConnection.ts";
import type { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";

/** A run of this party's that ended without closing its connection. */
export interface InterruptedRun {
  /** The id that run wrote its files under. */
  id: string;
  /** The id the partner that run met names its files by; absent where it is not
   * known to have met one. */
  partnerId?: string;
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
export interface InterruptedRunClearing {
  outcome: InterruptedRunOutcome;
  /** In delete mode, the id of the partner that read the stop message, where it
   * is known: that partner can write its own abort after the clearing. */
  stoppedPartnerId?: string;
}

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
  /** Bounds the wait for the partner to read the stop message. The whole
   * clearing is given this long in retain mode, and twice this in delete mode,
   * where the rest is for this party's files and the partner's to go. */
  partnerReadMs: number;
  log: ReturnType<typeof getLoggerForVerbosity>;
  signal: AbortSignal;
  wait: (ms: number) => Promise<void>;
}

/** One clearing: `client` starts no operation once `deadline` has passed, and
 * rejects instead. */
interface Clearing extends InterruptedRunDeps {
  deadline: number;
  /** Deletes this party's own temporary file whatever the time. */
  discardTemp: (path: string) => Promise<void>;
}

const stemOf = (name: string): string => name.slice(0, -".json".length);

/**
 * Whether `name` is a message the run `id` wrote: nothing but digits, or the
 * compact timestamp, counter and size (messageFilename), follows the id.
 *
 * @internal
 */
export const isMessageOf = (name: string, id: string): boolean =>
  name.startsWith(`${id}-`) &&
  /^(?:\d{8}T\d{6}-\d+-)?\d+\.json$/.test(name.slice(id.length + 1));

/**
 * Whether `name` is a file the run `id` leaves for a later one to clear: any
 * protocol file it names itself by, but for its abort marker, which stays for
 * the partner and stands in no later run's way.
 *
 * @internal
 */
export const isRunFile = (name: string, id: string): boolean =>
  isProtocolGrammarName(name) &&
  !isAbortMarkerName(name) &&
  (name.startsWith(`${id}-`) || name.endsWith(`-${id}${LOCK_SUFFIX}`));

/** @internal */
export async function clearInterruptedRun(
  deps: InterruptedRunDeps,
  run: InterruptedRun,
): Promise<InterruptedRunClearing> {
  const { retainFiles } = deps.options;
  const boundMs = deps.partnerReadMs * (retainFiles ? 1 : 2);
  const deadline = Date.now() + boundMs;
  const clearing: Clearing = {
    ...deps,
    deadline,
    client: startingNothingAfter(deadline, deps.client, () => {
      const seconds = Math.ceil(boundMs / 1000);
      return markStatesItsOwnNextStep(
        new UsageError(
          "Clearing the files an earlier run left in the exchange folder took " +
            `longer than ${seconds} second${seconds === 1 ? "" : "s"}, so this ` +
            "run stopped. Try again. If this happens again, remove the files " +
            "the earlier run left in the folder.",
        ),
      );
    }),
    discardTemp: (path) => deps.client.safeDelete(path),
  };
  return retainFiles
    ? { outcome: await clearRetained(clearing, run) }
    : clearDeleting(clearing, run);
}

// Every loop of a clearing works through the client, so the check is here and
// not in each: whoever writes the folder decides how many files there are.
function startingNothingAfter(
  deadline: number,
  client: FileTransportClient,
  passed: () => Error,
): FileTransportClient {
  return new Proxy(client, {
    get(target, member) {
      const operation: unknown = Reflect.get(target, member);
      if (typeof operation !== "function") return operation;
      return (...args: unknown[]): unknown =>
        Date.now() >= deadline
          ? Promise.reject(passed())
          : Reflect.apply(operation, target, args);
    },
  });
}

// Until the next look at the folder, or `until` where that is sooner.
const pause = (deps: Clearing, until = deps.deadline): Promise<void> =>
  deps.wait(
    Math.max(0, Math.min(deps.options.pollingFrequency, until - Date.now())),
  );

const namesIn = async (deps: Clearing, path: string): Promise<string[]> => {
  deps.signal.throwIfAborted();
  return (await deps.client.list(path)).map((file) => file.name);
};

async function publish(
  deps: Clearing,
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
    await renameOwnControlTemp(client, tempPath, finalPath, name);
  } catch (err) {
    await deps.discardTemp(tempPath);
    throw err;
  }
}

async function publishStop(
  deps: Clearing,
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
  deps: Clearing,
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
  if (answer === undefined && run.partnerId === undefined) {
    if (!own.includes(ownAck)) await publish(deps, ownAck, Buffer.alloc(0));
    return "cleared";
  }
  const partnerId = run.partnerId ?? answer!.slice(0, -answerSuffix.length);
  const partnerHello = inbound.find(
    (name) => peerIdFromControlName(name, "hello") === partnerId,
  );
  if (partnerHello !== undefined) {
    const helloAck = ackMarkerName(run.id, stemOf(partnerHello));
    if (!own.includes(helloAck)) await publish(deps, helloAck, Buffer.alloc(0));
  }
  const sent = own
    .filter((name) => isMessageOf(name, run.id))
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
  deps: Clearing,
  run: InterruptedRun,
  partnerId: string,
  stop: string,
): Promise<boolean> {
  const stopAck = ackMarkerName(partnerId, stemOf(stop));
  const own = new Set(await namesIn(deps, deps.outboundPath));
  let read = false;
  do {
    const inbound = await namesIn(deps, deps.inboundPath);
    read ||= inbound.includes(stopAck);
    const messages = inbound.filter((name) => isMessageOf(name, partnerId));
    for (const name of messages) {
      const ack = ackMarkerName(run.id, stemOf(name));
      if (own.has(ack)) continue;
      await publish(deps, ack, Buffer.alloc(0));
      own.add(ack);
    }
    if (read && messages.length > 0) return true;
    await pause(deps);
  } while (Date.now() < deps.deadline);
  return read;
}

// Delete mode. A hello standing alone met nobody and is deleted. Otherwise a
// partner may be bound to the interrupted run, and only its read of the stop
// message, which deletes the file, tells one that is from one that is not.
async function clearDeleting(
  deps: Clearing,
  run: InterruptedRun,
): Promise<InterruptedRunClearing> {
  const { client, outboundPath: path } = deps;
  const readBy = Date.now() + deps.partnerReadMs;
  let listed = await namesIn(deps, path);
  let partnerId = run.partnerId ?? partnerNamedIn(listed, run.id);
  while (partnerId === undefined) {
    const own = listed.filter((name) => isRunFile(name, run.id));
    if (own.length === 0) return { outcome: "cleared" };
    const [hello] = own;
    if (own.length > 1 || parseSizedControlName(hello)?.type !== "hello") break;
    try {
      await client.delete(joinFileSyncPath(path, hello));
      return { outcome: "cleared" };
    } catch (err) {
      // A partner that joined since the listing deletes the hello itself.
      listed = await namesIn(deps, path);
      if (listed.includes(hello)) throw err;
      partnerId = partnerNamedIn(listed, run.id);
      if (partnerId === undefined) await pause(deps);
    }
  }

  for (const name of listed)
    if (isMessageOf(name, run.id)) await deleteOwn(deps, name);
  const stop = await publishStop(deps, run, 0);
  let stopped = false;
  const seen = new Set(listed);
  try {
    while (!stopped && Date.now() < readBy) {
      await pause(deps, readBy);
      listed = await namesIn(deps, path);
      stopped = !listed.includes(stop);
      if (!stopped) listed.forEach((name) => seen.add(name));
      partnerId ??= partnerNamedIn(listed, run.id);
    }
    // The partner's run reads the hello and the lock before the stop message,
    // so they go only once the wait for that read is over.
    for (const name of await namesIn(deps, path))
      if (isRunFile(name, run.id)) await deleteOwn(deps, name);
  } catch (err) {
    await sweepOwn(deps, run.id).catch(() => {});
    throw err;
  }
  if (!stopped) return { outcome: "cleared" };
  if (partnerId !== undefined)
    await drainStoppedPartner(deps, partnerId, listed, seen);
  return { outcome: "partner-stopped", stoppedPartnerId: partnerId };
}

// A delete that fails for any reason but the file being gone ends the clearing,
// so that the run is not taken for cleared.
async function deleteOwn(deps: Clearing, name: string) {
  try {
    await deps.client.delete(joinFileSyncPath(deps.outboundPath, name));
  } catch (err) {
    if ((await namesIn(deps, deps.outboundPath)).includes(name)) throw err;
  }
}

// After a failure, so whatever this cannot delete is left. Not namesIn, which
// refuses once the connection is closing.
async function sweepOwn(
  { client, outboundPath }: Clearing,
  id: string,
): Promise<void> {
  for (const { name } of await client.list(outboundPath))
    if (isRunFile(name, id))
      await client.safeDelete(joinFileSyncPath(outboundPath, name));
}

// The other party of the run `id`, by the files in its folder: the other id of
// a lock that names the run, else the one other writer of a hello or a joining
// sentinel, which is taken for it unproved. A partner that joined deleted this
// run's hello and left only its own, which names nobody. Undefined where the
// files name none, or more than one.
function partnerNamedIn(
  names: readonly string[],
  id: string,
): string | undefined {
  const ids = new Set<string>();
  for (const name of names) {
    if (name.endsWith(LOCK_SUFFIX)) {
      const pair = name.slice(0, -LOCK_SUFFIX.length);
      if (pair.startsWith(`${id}-`)) return pair.slice(id.length + 1);
      if (pair.endsWith(`-${id}`)) return pair.slice(0, -id.length - 1);
    }
    const writer =
      peerIdFromControlName(name, "hello") ??
      peerIdFromControlName(name, "joining");
    if (writer !== undefined && writer !== id) ids.add(writer);
  }
  const [only] = ids;
  return ids.size === 1 ? only : undefined;
}

// A stopped partner closes its connection only once its last message is read,
// and then deletes its own files. Its messages are deleted unread here, since
// no run is left to read them. A hello first listed after it stopped is a new
// run's. Its files can be gone here before it writes its abort, which the
// rendezvous then deletes (FileSyncRendezvous.takeStoppedPartnerMessages).
async function drainStoppedPartner(
  deps: Clearing,
  partnerId: string,
  first: string[],
  seenBefore: ReadonlySet<string>,
): Promise<void> {
  let listed = first;
  for (;;) {
    const left = listed.filter(
      (name) =>
        isRunFile(name, partnerId) &&
        (peerIdFromControlName(name, "hello") === undefined ||
          seenBefore.has(name)),
    );
    if (left.length === 0) return;
    for (const name of left)
      if (isMessageOf(name, partnerId))
        await deps.client.safeDelete(joinFileSyncPath(deps.inboundPath, name));
    await pause(deps);
    if (Date.now() >= deps.deadline) return;
    listed = await namesIn(deps, deps.inboundPath);
  }
}
