import { expect, test } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

import { MAX_ENDPOINT_HOST_LENGTH } from "@alcove/exchange-file/invitation";

import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";

// The connect-option tests never dial, and construction only needs a
// FileTransportClient reference, so an inert stub suffices. The probe behavior
// is covered in packages/file-sync/test/fileSyncConnection.test.ts; the refusal
// tests below dial a stub that fires the installed verifier, so they render
// what an operator actually sees rather than a message this file re-assembles.
const inertClient: FileTransportClient = {
  connect: async () => {},
  end: async () => {},
  list: async () => [],
  get: async () => Buffer.alloc(0) as Buffer<ArrayBufferLike>,
  put: async () => undefined,
  delete: async () => {},
  safeDelete: async () => {},
  rename: async () => {},
  createExclusive: async () => {},
  exists: async () => false,
};

// A raw OpenSSH host-key blob: a uint32 length prefix, the key-type string, and
// the key bytes. Nothing bounds what a server puts in the type field, so it is
// written here exactly as sent and keyTypeFromBlob decides what is composed.
function hostKeyBlob(keyType: string): Buffer<ArrayBuffer> {
  const type = Buffer.from(keyType, "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(type.length, 0);
  return Buffer.concat([header, type, Buffer.alloc(32, 7)]);
}

// A transport whose connect() presents `keyBlob` to whatever hostVerifier was
// installed and then rejects the way ssh2 does on a refusal, so open() reaches
// its host-key catch and composes the refusal exactly as production does.
function hostKeyMockClient(keyBlob: Buffer): FileTransportClient {
  return {
    ...inertClient,
    connect: (options: Record<string, unknown>) =>
      new Promise<void>((resolve, reject) => {
        const hostVerifier = options["hostVerifier"] as (
          blob: Buffer,
          verify: (permitted: boolean) => void,
        ) => void;
        hostVerifier(keyBlob, (permitted: boolean) => {
          if (permitted) resolve();
          else reject(new Error("Host denied (verification failed)"));
        });
      }),
  };
}

// The renderer's own cause-link separator, read back out of a two-link render
// rather than restated here, so splitting a rendered chain into its links cannot
// drift from the framing the renderer emits.
const CAUSE_SEPARATOR = sanitizeErrorForDisplay(
  new Error("a", { cause: new Error("b") }),
).slice(1, -1);

const linksOf = (rendered: string): string[] => rendered.split(CAUSE_SEPARATOR);

// Refuse a connection through the REAL open() path and render what the operator
// sees: sanitizeErrorForDisplay over the whole ConnectionError cause chain,
// which is the boundary every consumer shows this at. Driving open() rather than
// the verifier alone is what puts the partition itself under test -- the summary
// and the per-fragment cause links are composed by the connect catch, not here.
async function renderRefusal(
  config: SFTPConnectionConfig,
  keyType: string,
): Promise<string> {
  return renderRefusalFromBlob(config, hostKeyBlob(keyType));
}

async function renderRefusalFromBlob(
  config: SFTPConnectionConfig,
  keyBlob: Buffer,
): Promise<string> {
  const conn = new FileSyncConnection(hostKeyMockClient(keyBlob), {
    verbose: -1,
  });
  const err: unknown = await conn.open(config).catch((e: unknown) => e);
  return sanitizeErrorForDisplay(err);
}

const renderNoPinRefusal = (
  keyType: string,
  host = "sftp.example.org",
): Promise<string> =>
  renderRefusal({ channel: "sftp", server: { host } }, keyType);

// The configured host is the OTHER adversary-reachable fragment on the no-pin
// refusal: on the acceptor route it is copied verbatim from the partner's
// invitation endpoint, and the operator-config schema bounds it in neither
// length nor format, so MAX_ENDPOINT_HOST_LENGTH is a floor on what can arrive,
// not a ceiling. A host at that floor sits on its own link and is delivered
// whole; past the link budget, the cap falls on that link and no other.
test("a partner-supplied host at its schema's full length reaches the operator whole", async () => {
  const keyType = "ssh-ed25519";
  const presented = await computeHostKeyFingerprint(hostKeyBlob(keyType));
  const host = "h".repeat(MAX_ENDPOINT_HOST_LENGTH);
  const rendered = await renderNoPinRefusal(keyType, host);

  expect(rendered).toContain(presented);
  expect(rendered).toContain(
    "set connection.server.host_key_fingerprint to pin it",
  );
  expect(linksOf(rendered)).toContain(`configured host: ${host}`);
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
});
