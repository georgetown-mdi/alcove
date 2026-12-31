import { describe, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { decideCommandLinePairTarget } from "@psi/managed/managedPairRecognition";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSide,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";

// Where a command-line pair lands once no stored record holds its secret. The
// store makes the decision inside its transaction; the transaction itself,
// against real IndexedDB, is the browser suite's.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function runnable(
  side: ManagedExchangeSide = "inviter",
  label = "Riverbend quarterly",
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord({
      label,
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
      }),
      side,
      sharedSecret: generateSharedSecret(),
    }),
  );
}

/** A configuration-only record on the same terms: what an alcove.yaml
 * imported without its key file installs. */
function configurationOnly(
  side: ManagedExchangeSide = "inviter",
): ManagedExchangeRecord {
  const { sharedSecret: _secret, ...rest } = runnable(side, "");
  return rest;
}

/** `record` on other agreed terms. */
function onOtherTerms(record: ManagedExchangeRecord): ManagedExchangeRecord {
  return {
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      linkageTerms: {
        ...linkageTerms,
        linkageKeys: linkageTerms.linkageKeys.slice(1),
      },
    },
  };
}

describe("a pair whose secret no stored record holds", () => {
  test("a configuration-only record with equal terms and side is offered, then completed in place", () => {
    const stored = configurationOnly();
    const imported = runnable();

    expect(decideCommandLinePairTarget([stored], imported)).toEqual({
      kind: "stored-copy",
      copies: [{ id: stored.id, label: "", state: "configuration-only" }],
    });
    expect(
      decideCommandLinePairTarget([stored], imported, {
        into: { id: stored.id },
      }),
    ).toEqual({ kind: "complete", into: stored });
  });

  test("declined, installs the pair as a new record", () => {
    const stored = configurationOnly();

    expect(
      decideCommandLinePairTarget([stored], runnable(), {
        besideIds: [stored.id],
      }),
    ).toEqual({ kind: "no-match" });
  });

  test("unequal terms or side offer nothing, and the pair installs fresh", () => {
    const imported = runnable("inviter");
    for (const stored of [
      configurationOnly("acceptor"),
      onOtherTerms(configurationOnly()),
    ])
      expect(decideCommandLinePairTarget([stored], imported)).toEqual({
        kind: "no-match",
      });
  });

  test("a runnable record with equal terms and side is offered, then replaced under the store's lock", () => {
    const stored = runnable();

    expect(decideCommandLinePairTarget([stored], runnable())).toEqual({
      kind: "stored-copy",
      copies: [
        { id: stored.id, label: "Riverbend quarterly", state: "runs-here" },
      ],
    });
    expect(
      decideCommandLinePairTarget([stored], runnable(), {
        into: { id: stored.id },
      }),
    ).toEqual({
      kind: "replace",
      id: stored.id,
      sharedSecret: stored.sharedSecret,
    });
  });

  test("names every qualifying record, less those declined", () => {
    const first = configurationOnly();
    const second = configurationOnly();
    const live = runnable();
    const records = [first, live, second];

    expect(decideCommandLinePairTarget(records, runnable())).toMatchObject({
      kind: "stored-copy",
      copies: [
        { id: first.id, state: "configuration-only" },
        { id: live.id, state: "runs-here" },
        { id: second.id, state: "configuration-only" },
      ],
    });
    expect(
      decideCommandLinePairTarget(records, runnable(), {
        besideIds: [first.id, live.id],
      }),
    ).toMatchObject({ kind: "stored-copy", copies: [{ id: second.id }] });
  });

  test("a chosen record that no longer qualifies is refused rather than installed beside", () => {
    const stored = configurationOnly();

    for (const records of [
      [],
      [{ ...configurationOnly("acceptor"), id: stored.id }],
      [{ ...onOtherTerms(configurationOnly()), id: stored.id }],
    ])
      expect(
        decideCommandLinePairTarget(records, runnable(), {
          into: { id: stored.id },
        }),
      ).toEqual({ kind: "chosen-copy-changed" });
  });
});
