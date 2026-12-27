import { describe, expect, test } from "vitest";

import {
  ConnectionError,
  PartnerProtocolRefusalError,
} from "@alcove/errors/errors";
import { supportedVersions, runKex } from "@alcove/core/kex";
import { selectRendezvousVersions } from "@alcove/core/connection/fileSyncRendezvous";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import type { OlderVersionSide } from "@alcove/errors/errors";
import type { SupportedVersions } from "@alcove/connection/versionHello";

import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";

import { buildErrorEvent } from "../../src/eventStream";
import {
  PARTNER_REFUSED_NEXT_STEP,
  VERSION_MISMATCH_NEXT_STEP,
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";

const PSK = new Uint8Array(32).fill(0x42);

function offer(protocol: number[]): SupportedVersions {
  return { kex: supportedVersions().kex, protocol, envelope: [1] };
}

/** Each side's refusal of a key exchange where this side offers `local` and
 * the partner `partner`, initiator first. */
async function kexRefusals(
  local: number[],
  partner: number[],
): Promise<[unknown, unknown]> {
  const [a, b] = createMessagePipe();
  const [initiator, responder] = await Promise.allSettled([
    runKex(a, "initiator", PSK, true, { history: [] }, offer(local)),
    runKex(b, "responder", PSK, true, { history: [] }, offer(partner)),
  ]);
  if (initiator.status !== "rejected" || responder.status !== "rejected")
    throw new Error("expected both sides to refuse");
  return [initiator.reason, responder.reason];
}

/** This side's refusal of a file-sync partner's rendezvous hello. */
function fileSyncRefusal(local: number[], partner: number[]): unknown {
  const selection = selectRendezvousVersions(
    { protocol: local, envelope: [1] },
    {
      locklessRendezvous: false,
      retainFiles: false,
      versions: { protocol: partner, envelope: [1] },
    },
  );
  if (selection.ok) throw new Error("expected the hello to be refused");
  return selection.refusal;
}

function expectVersionMismatchStep(
  err: unknown,
  olderVersion: OlderVersionSide,
): void {
  const step = VERSION_MISMATCH_NEXT_STEP[olderVersion];
  const event = buildErrorEvent(err, "run");
  expect(exitCodeForError(err)).toBe(PARTNER_REFUSED_EXIT_CODE);
  expect(event.olderVersion).toBe(olderVersion);
  expect(event.nextStep).toBe(step);
  expect(event.recoveryHint).toBe(true);
  expect(event.message).toBe(renderFailureForOperator(err));
  expect(event.message.endsWith(`\n${step}`)).toBe(true);
  expect(event.message).not.toContain(PARTNER_REFUSED_NEXT_STEP);
}

describe("a refusal over a version mismatch", () => {
  test("at the key exchange, names the older side on each and tells it to update", async () => {
    const [older, newer] = await kexRefusals([1], [2]);
    expectVersionMismatchStep(older, "this-party");
    expectVersionMismatchStep(newer, "partner");
    expect(renderFailureForOperator(older)).toBe(
      "the partner runs a version of Alcove this party cannot exchange " +
        "with; this party runs the older version and must update\n" +
        "You run the older version of Alcove: update it to the latest " +
        "version (in a container, pull the latest image, or move a pinned " +
        "version to it), then run the exchange again.",
    );
    expect(renderFailureForOperator(newer)).toBe(
      "the partner runs a version of Alcove this party cannot exchange " +
        "with; the partner runs the older version and must update\n" +
        "Your partner runs the older version of Alcove: ask them to update " +
        "it, then run the exchange again. In a browser, reloading the page " +
        "updates it; on the command line, updating to the latest version " +
        "does (in a container, by pulling the latest image or moving a " +
        "pinned version to it), and a console also needs a restart.",
    );
  });

  test("at a file-sync rendezvous hello, reaches the same steps", () => {
    const older = fileSyncRefusal([1], [2, 3]);
    const newer = fileSyncRefusal([2, 3], [1]);
    expectVersionMismatchStep(older, "this-party");
    expectVersionMismatchStep(newer, "partner");
    expect(renderFailureForOperator(older)).toContain(
      "; this party runs the older version and must update\n",
    );
    expect(renderFailureForOperator(newer)).toContain(
      "; the partner runs the older version and must update\n",
    );
  });

  test("where neither side's versions lie below the other's, names neither", () => {
    const refusal = fileSyncRefusal([1, 3], [2]);
    expectVersionMismatchStep(refusal, "unknown");
    expect(renderFailureForOperator(refusal)).toContain(
      "; the party on the older version must update\n",
    );
  });

  test("behind the message bridge's transport wrap, keeps the side", () => {
    const refusal = new PartnerProtocolRefusalError("unrecognized format", {
      olderVersion: "unknown",
    });
    expectVersionMismatchStep(
      new ConnectionError("receive failed", "transport", { cause: refusal }),
      "unknown",
    );
  });

  test("a partner refusal not over a version keeps the partner-refusal step and states no side", () => {
    const refusal = new PartnerProtocolRefusalError("malformed setup");
    const event = buildErrorEvent(refusal, "run");
    expect(event.nextStep).toBe(PARTNER_REFUSED_NEXT_STEP);
    expect("olderVersion" in event).toBe(false);
  });
});
