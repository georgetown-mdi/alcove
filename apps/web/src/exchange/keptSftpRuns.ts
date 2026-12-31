/**
 * The last SFTP run of this tab in each folder, on either side of an
 * invitation, kept in session storage until its close finds nothing left to
 * clear or its exchange completes, so that the next run there clears what it
 * left (docs/spec/FILE_SYNC_RUN.md, Clearing an interrupted run). It outlives
 * the invitation. It holds file name ids and a digest: no address, account,
 * invitation or sign-in.
 */

import { z } from "zod";

import { MAX_FILE_NAME_BYTES } from "@alcove/file-sync/fileSyncRendezvous";
import { getLogger } from "@alcove/untrusted-text/logger";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import { whenDiagnostic } from "@utils/diagnostics";

import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SftpRunRecord } from "@psi/transport/sftpRunConnection";

const log = getLogger("keptSftpRuns");

const STORAGE_KEY = "alcove-sftp-runs";

/** The most folders a tab keeps a run of, the oldest run dropped first. An
 * arbitrary working value. */
export const MAX_KEPT_SFTP_RUNS = 8;

/** How long a run is kept. An arbitrary working value. */
export const MAX_KEPT_SFTP_RUN_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** What a run is kept for. A run in any other folder, or on another side,
 * account, relay or file handling, never takes it. */
export interface SftpRunPlace {
  /** The connection, of which no credential is read. */
  connection: SFTPConnectionConfig;
  relayUrl: string;
  /** Whether the run accepts the invitation rather than makes it. */
  accepting: boolean;
}

const KeptRunSchema = z.strictObject({
  /** {@link placeDigest} of where it ran. */
  place: z.string().regex(/^[0-9a-f]{64}$/),
  /** The id its files on the server are named by. */
  id: z.uuidv4(),
  /** The id the partner it met names its files by. */
  partnerId: z
    .string()
    .min(1)
    .check(maxCodeUnits(MAX_FILE_NAME_BYTES))
    .optional(),
  /** When it was last written, in milliseconds since the epoch. */
  at: z.int().nonnegative(),
});

type KeptRun = z.infer<typeof KeptRunSchema>;

const KeptRunsSchema = z.array(KeptRunSchema).max(MAX_KEPT_SFTP_RUNS);

const DEFAULT_SFTP_PORT = 22;

async function placeDigest({
  connection: { server, options },
  relayUrl,
  accepting,
}: SftpRunPlace): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([
        accepting ? "accepting" : "inviting",
        relayUrl,
        server.host,
        server.port ?? DEFAULT_SFTP_PORT,
        server.path ?? null,
        server.inboundPath ?? null,
        server.outboundPath ?? null,
        server.username ?? null,
        options?.retainFiles === true ? "kept" : "deleted",
      ]),
    ),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** What storage refused to take, which this page then reads in its place. */
let refusedByStorage: ReadonlyArray<KeptRun> | undefined;

function storedRuns(): ReadonlyArray<KeptRun> {
  try {
    const raw = globalThis.sessionStorage.getItem(STORAGE_KEY);
    return raw === null ? [] : KeptRunsSchema.parse(parseBoundedJson(raw));
  } catch {
    return [];
  }
}

function keptRuns(): ReadonlyArray<KeptRun> {
  const now = Date.now();
  return (refusedByStorage ?? storedRuns()).filter(
    ({ at }) => Math.abs(now - at) <= MAX_KEPT_SFTP_RUN_AGE_MS,
  );
}

function keepRuns(runs: ReadonlyArray<KeptRun>): void {
  const kept = [...runs]
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_KEPT_SFTP_RUNS);
  try {
    if (kept.length === 0) globalThis.sessionStorage.removeItem(STORAGE_KEY);
    else globalThis.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(kept));
    refusedByStorage = undefined;
  } catch (error) {
    refusedByStorage = kept;
    whenDiagnostic(() => log.warn("keeping an SFTP run failed:", error));
  }
}

/** The runs begun in this page, whose closes {@link closesOfThisPage} holds. */
const begunInThisPage = new Set<string>();

/** The close of the last SFTP connection this page opened in a place, until it
 * settles. */
const closesOfThisPage = new Map<string, Promise<void>>();

const lockNameOf = (id: string): string => `alcove-sftp-run:${id}`;

function lockManager(): LockManager | undefined {
  return (globalThis.navigator as Navigator | undefined)?.locks;
}

/** Whether another tab still has the run `id` open: a duplicated tab starts
 * with a copy of its original's session storage, live runs included. */
async function openInAnotherTab(id: string): Promise<boolean> {
  if (begunInThisPage.has(id)) return false;
  try {
    const { held = [] } = (await lockManager()?.query()) ?? {};
    return held.some(({ name }) => name === lockNameOf(id));
  } catch {
    return false;
  }
}

/** The record of the last SFTP run in `place`. */
export async function keptSftpRunRecord(
  place: SftpRunPlace,
): Promise<SftpRunRecord> {
  const digest = await placeDigest(place);
  const last = () => keptRuns().find((run) => run.place === digest);
  const others = () => keptRuns().filter((run) => run.place !== digest);
  const keep = (run: Pick<KeptRun, "id" | "partnerId">) =>
    keepRuns([{ place: digest, ...run, at: Date.now() }, ...others()]);
  return {
    interrupted: async () => {
      const run = last();
      if (run === undefined || (await openInAnotherTab(run.id)))
        return undefined;
      const { id, partnerId } = run;
      return { id, ...(partnerId !== undefined && { partnerId }) };
    },
    began: (id) => {
      begunInThisPage.add(id);
      keep({ id });
      const closed = closesOfThisPage.get(digest);
      if (closed !== undefined)
        lockManager()
          ?.request(lockNameOf(id), () => closed)
          .catch((error: unknown) => {
            whenDiagnostic(() =>
              log.warn("holding a run's lock failed:", error),
            );
          });
    },
    partnerMet: (id, partnerId) => keep({ id, partnerId }),
    nothingLeft: (id) => {
      if (last()?.id === id) keepRuns(others());
    },
    opened: (closed) => {
      closesOfThisPage.set(digest, closed);
      void closed.then(() => {
        if (closesOfThisPage.get(digest) === closed)
          closesOfThisPage.delete(digest);
      });
    },
    earlierClosed: () => closesOfThisPage.get(digest) ?? Promise.resolve(),
  };
}
