import { expect } from "vitest";

import type { PackedEngine } from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "../../src/connection/psiElementScan";
import { InProcessPsiEngine } from "../../src/psi/psiEngine";
import { isPsiLibraryFailure, ProtocolRefusalError } from "../../src/errors";
import { classifyFailure } from "../../src/failureClass";

import type {
  InProcessPsiEngineOptions,
  PsiEngineMode,
} from "../../src/psi/psiEngine";
import { psiTestKey } from "./fixedKeyPsiLibrary";
import {
  referenceAssociationTable,
  referenceSetup,
  reMaskedSet,
  maskedSet,
} from "./packedPsiReference";

// The wire claim the chunked engine rests on: splitting one operation and
// reassembling the chunk results yields the BYTES a single call over the whole
// set produces, for the server setup, the client request and the server
// response, and the element-identical association table.
// Driven against the library under the same key on both sides rather than
// argued, and run over every backend the running platform has.

const SERVER_KEY = psiTestKey(0x11);
const CLIENT_KEY = psiTestKey(0x22);
const MODES: ReadonlyArray<PsiEngineMode> = [
  "identifier-revealing",
  "count-only-permuted",
];

/** A set and the partner set overlapping it on every other value. */
export function chunkIdentityValues(total: number): {
  serverValues: Array<string>;
  clientValues: Array<string>;
} {
  return {
    serverValues: Array.from({ length: total }, (_, index) => `v-${index}`),
    clientValues: Array.from({ length: total }, (_, index) =>
      index % 2 === 0 ? `v-${index}` : `joiner-only-${index}`,
    ),
  };
}

function engine(
  library: PackedEngine,
  role: "starter" | "joiner",
  mode: PsiEngineMode,
  chunkElements: number | undefined,
  maskingMemoryBudgetBytes?: number,
): InProcessPsiEngine {
  const options: InProcessPsiEngineOptions = {
    secretKey: role === "starter" ? SERVER_KEY : CLIENT_KEY,
    ...(chunkElements === undefined ? {} : { chunkElements }),
    ...(maskingMemoryBudgetBytes === undefined
      ? {}
      : { maskingMemoryBudgetBytes }),
  };
  return new InProcessPsiEngine(library, role, role, mode, options);
}

/**
 * Asserts that a chunked engine reproduces the single call's output for every
 * operation of an identifier-revealing round, and returns the processed counts
 * each operation reported so a caller can assert the cadence.
 *
 * `chunkElements` sets the chunk size; left out, the shipped sizing policy
 * decides, which is what a run at production scale exercises.
 * `maskingMemoryBudgetBytes` sizes both parties' masking calls to that
 * engine memory.
 */
export async function expectChunkedRoundMatchesSingleCall(params: {
  library: PackedEngine;
  serverValues: ReadonlyArray<string>;
  clientValues: ReadonlyArray<string>;
  chunkElements?: number;
  maskingMemoryBudgetBytes?: number;
}): Promise<Record<string, Array<number>>> {
  const {
    library,
    serverValues,
    clientValues,
    chunkElements,
    maskingMemoryBudgetBytes,
  } = params;
  const starter = engine(
    library,
    "starter",
    "identifier-revealing",
    chunkElements,
    maskingMemoryBudgetBytes,
  );
  const joiner = engine(
    library,
    "joiner",
    "identifier-revealing",
    chunkElements,
    maskingMemoryBudgetBytes,
  );
  const processed: Record<string, Array<number>> = {};
  let operation = "";
  const observe = (target: InProcessPsiEngine): void =>
    target.observeProcessedElements((count) =>
      (processed[operation] ??= []).push(count),
    );
  observe(starter);
  observe(joiner);
  try {
    const whole = referenceSetup(library, SERVER_KEY, serverValues);
    const wholeRequest = maskedSet(library, CLIENT_KEY, clientValues);
    const wholeResponse = reMaskedSet(library, SERVER_KEY, wholeRequest);
    const wholeTable = referenceAssociationTable(
      library,
      CLIENT_KEY,
      whole.setup,
      wholeResponse,
    );

    operation = "createServerSetup";
    const chunkedSetup = await starter.createServerSetup(serverValues);
    expect(chunkedSetup.setup).toEqual(whole.setup);
    expect(chunkedSetup.permutation).toStrictEqual(whole.permutation);

    operation = "createClientRequest";
    const chunkedRequest = await joiner.createClientRequest(clientValues);
    expect(chunkedRequest).toEqual(wholeRequest);

    operation = "processClientRequest";
    const chunkedResponse = await starter.processClientRequest(chunkedRequest);
    expect(chunkedResponse).toEqual(wholeResponse);

    operation = "computeAssociationTable";
    await joiner.receiveServerSetup(chunkedSetup.setup);
    expect(await joiner.computeAssociationTable(chunkedResponse)).toStrictEqual(
      wholeTable,
    );
  } finally {
    starter.dispose();
    joiner.dispose();
  }
  return processed;
}

/**
 * A partner setup over `serverValues` whose element at `repeatAt` repeats the
 * element before it.
 */
export function repeatedSetupElement(params: {
  library: PackedEngine;
  serverValues: ReadonlyArray<string>;
  repeatAt: number;
}): Uint8Array {
  const { library, serverValues, repeatAt } = params;
  const { setup } = referenceSetup(library, SERVER_KEY, serverValues);
  setup.copyWithin(
    repeatAt * PSI_ELEMENT_BYTES,
    (repeatAt - 1) * PSI_ELEMENT_BYTES,
    repeatAt * PSI_ELEMENT_BYTES,
  );
  return setup;
}

/**
 * Asserts that a partner setup repeating one element, at `repeatAt` and the
 * element before it, is refused in either mode as the setup arrives, rather
 * than counted or paired twice: a protocol error with the named diagnosis,
 * never the library's failure.
 */
export async function expectRepeatedSetupElementRefused(params: {
  library: PackedEngine;
  serverValues: ReadonlyArray<string>;
  repeatAt: number;
}): Promise<void> {
  const { library, serverValues, repeatAt } = params;
  for (const mode of MODES) {
    const joiner = engine(library, "joiner", mode, undefined);
    try {
      const setup = repeatedSetupElement({
        library,
        serverValues,
        repeatAt,
      });
      const caught = await joiner.receiveServerSetup(setup).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(caught).toBeInstanceOf(ProtocolRefusalError);
      expect((caught as Error).message).toBe(
        "joiner protocol error: PSI server setup is not in strictly ascending element order",
      );
      expect(classifyFailure(caught)).toBe("partner-refused");
      expect(isPsiLibraryFailure(caught)).toBe(false);
    } finally {
      joiner.dispose();
    }
  }
}
