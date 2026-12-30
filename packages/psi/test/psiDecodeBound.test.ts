import { afterEach, describe, expect, test, vi } from "vitest";
import PSI from "@openmined/psi.js";

import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import { ProtocolRefusalError } from "@alcove/errors/errors";

import { PSIParticipant } from "../src/participant.ts";
import { InProcessPsiEngine } from "../src/psiEngine.ts";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";

import { UNBOUNDED_PSI_ELEMENTS } from "../src/testing/psiElementBounds.ts";

import type { PackedEngine } from "@openmined/psi.js/packed";

import type { PsiElementBounds } from "../src/singlePassSizing.ts";

// A partner's PSI setup, request and response must each be a whole number of
// PSI_ELEMENT_BYTES-byte elements, on every channel and strategy, and one
// that is not is refused before any byte of it reaches the engine.

afterEach(() => {
  vi.restoreAllMocks();
});

const psiLibrary = await PSI();

const SERVER_VALUES = ["Alice", "Bob", "Carol", "David", "Erin", "Frank"];
const CLIENT_VALUES = ["Carol", "Erin", "Gus", "Hana", "Ivan", "Jo"];

function participant(
  role: "starter" | "joiner",
  elementBounds: PsiElementBounds = UNBOUNDED_PSI_ELEMENTS,
): PSIParticipant {
  return new PSIParticipant(
    role === "starter" ? "server" : "client",
    psiLibrary,
    { role, verbose: -1 },
    elementBounds,
  );
}

// A set of `count` two-byte elements, distinct and ascending: for the counts
// used here, never a whole number of PSI_ELEMENT_BYTES-byte elements.
function shortElements(count: number): Uint8Array {
  const set = new Uint8Array(2 * count);
  for (let index = 0; index < count; index += 1) set[2 * index + 1] = index + 1;
  return set;
}

// A real round: the sender's setup, the receiver's request and the sender's
// response to it, each built by `library`.
async function honestRound(library: PackedEngine = psiLibrary): Promise<{
  setup: Uint8Array;
  request: Uint8Array;
  response: Uint8Array;
}> {
  const sender = new InProcessPsiEngine(
    library,
    "starter",
    "sender",
    "identifier-revealing",
  );
  const receiver = new InProcessPsiEngine(
    library,
    "joiner",
    "receiver",
    "identifier-revealing",
  );
  try {
    const { setup } = await sender.createServerSetup(SERVER_VALUES);
    const request = await receiver.createClientRequest(CLIENT_VALUES);
    const response = await sender.processClientRequest(request);
    return { setup, request, response };
  } finally {
    sender.dispose();
    receiver.dispose();
  }
}

// A round `library` builds holds one PSI_ELEMENT_BYTES-byte compressed point
// a value, and nothing else.
async function expectElementsOfOneLength(library: PackedEngine): Promise<void> {
  const { setup, request, response } = await honestRound(library);
  const expectPoints = (set: Uint8Array, count: number) => {
    expect(set.byteLength).toBe(count * PSI_ELEMENT_BYTES);
    for (let at = 0; at < set.byteLength; at += PSI_ELEMENT_BYTES)
      expect([0x02, 0x03]).toContain(set[at]);
  };
  expectPoints(setup, SERVER_VALUES.length);
  expectPoints(request, CLIENT_VALUES.length);
  expectPoints(response, CLIENT_VALUES.length);
}

const nativeLibrary = await loadNativeAddonOrSkip();

describe("the element length", () => {
  for (const [backend, library] of [
    ["wasm", psiLibrary],
    ["native", nativeLibrary],
  ] as const)
    test.skipIf(library === undefined)(
      `every element of a real setup, request and response is PSI_ELEMENT_BYTES long (${backend})`,
      async () => {
        await expectElementsOfOneLength(library!);
      },
    );

  test("a request not a whole number of elements is refused before it reaches the engine", async () => {
    const sender = participant("starter");
    const allocate = vi.spyOn(psiLibrary, "allocateBytes");
    const refusal = sender.processClientRequest(shortElements(64));
    await expect(refusal).rejects.toThrow(
      /malformed inbound PSI request frame/,
    );
    await expect(refusal).rejects.toBeInstanceOf(ProtocolRefusalError);
    expect(allocate).not.toHaveBeenCalled();
  });

  test.each([
    ["one byte short", -1, /malformed inbound PSI response frame/],
    [
      "one byte long",
      1,
      /inbound PSI response is \d+ bytes, over the \d+ bytes of the request this party sent/,
    ],
  ])(
    "a setup and a response %s of whole elements are refused as malformed",
    async (_label, change, responseRefusal) => {
      const { setup, response } = await honestRound();
      const resized = (set: Uint8Array) => {
        const out = new Uint8Array(set.byteLength + change);
        out.set(set.subarray(0, Math.min(set.byteLength, out.byteLength)));
        return out;
      };

      const receiver = participant("joiner");
      await receiver.createClientRequest(CLIENT_VALUES);
      const setupRefusal = receiver.computeValueMatches(
        resized(setup),
        response,
      );
      await expect(setupRefusal).rejects.toThrow(
        /malformed inbound PSI serverSetup frame/,
      );
      await expect(setupRefusal).rejects.toBeInstanceOf(ProtocolRefusalError);

      const second = participant("joiner");
      await second.createClientRequest(CLIENT_VALUES);
      await expect(
        second.computeValueMatches(setup, resized(response)),
      ).rejects.toThrow(responseRefusal);
    },
  );

  test("an honest round matches", async () => {
    const sender = participant("starter");
    const receiver = participant("joiner");
    try {
      const { setup } = await sender.createServerSetup(SERVER_VALUES);
      const request = await receiver.createClientRequest(CLIENT_VALUES);
      const response = await sender.processClientRequest(request);
      const [local, partner] = await receiver.computeValueMatches(
        setup,
        response,
      );
      expect(local.map((index) => CLIENT_VALUES[index]).sort()).toEqual([
        "Carol",
        "Erin",
      ]);
      expect(partner).toHaveLength(2);
    } finally {
      sender.dispose();
      receiver.dispose();
    }
  });
});
