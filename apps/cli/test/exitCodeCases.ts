import {
  AuthenticationError,
  ConnectionError,
  InternalConsistencyError,
  PeerAbortError,
  UsageError,
  ProtocolRefusalError,
} from "@alcove/errors/errors";
import { ReceiptVerificationError } from "@alcove/core/records/signedReceipt";

import { PERSISTENCE_LOSS_EXIT_CODE } from "@alcove/cli-contract";

import { InputNotFoundError, withExitCode } from "../src/util/exit";

/**
 * One error per class `exitCodeForError` (src/util/exit.ts) distinguishes, with
 * the exit code docs/CLI.md's exit-code table states a command reports for it.
 *
 * A boundary reads that classification when its errors vary; a boundary
 * whose errors are all usage faults exits 64 outright instead. Either way,
 * a boundary test plants each of these at the call the boundary wraps and
 * asserts the code the process exits with. `plant` returns a fresh error
 * per case so a test can throw it and a later assertion can still name
 * what it threw.
 *
 * @internal test-only
 */
export const ERROR_CLASS_EXIT_CODES: ReadonlyArray<{
  readonly planted: string;
  readonly code: number;
  readonly plant: () => unknown;
}> = [
  {
    planted: "a UsageError",
    code: 64,
    plant: () => new UsageError("the operator supplied something unusable"),
  },
  {
    planted: 'a ConnectionError of kind "usage"',
    code: 64,
    plant: () =>
      new ConnectionError("the caller misused the transport", "usage"),
  },
  {
    planted: 'a ConnectionError of kind "transport"',
    code: 69,
    plant: () => new ConnectionError("the server went away", "transport"),
  },
  {
    planted: 'a UsageError behind a ConnectionError of kind "transport"',
    code: 64,
    plant: () =>
      new ConnectionError(
        "the directory holds a corrupt message file",
        "transport",
        {
          cause: new UsageError("the message file is corrupt"),
        },
      ),
  },
  {
    planted: 'a UsageError behind a ConnectionError of kind "security"',
    code: 69,
    plant: () =>
      new ConnectionError("a frame failed its integrity check", "security", {
        cause: new UsageError("an inner refusal"),
      }),
  },
  {
    planted: "an AuthenticationError",
    code: 77,
    plant: () => new AuthenticationError("key exchange authentication failed"),
  },
  {
    planted:
      'an AuthenticationError behind a ConnectionError of kind "transport"',
    code: 77,
    plant: () =>
      new ConnectionError("the message send failed", "transport", {
        cause: new AuthenticationError("key exchange authentication failed"),
      }),
  },
  {
    planted:
      'an AuthenticationError behind a ConnectionError of kind "security"',
    code: 69,
    plant: () =>
      new ConnectionError("a frame failed its integrity check", "security", {
        cause: new AuthenticationError("an inner refusal"),
      }),
  },
  {
    planted: "an InternalConsistencyError",
    code: 70,
    plant: () =>
      new InternalConsistencyError("two derivations of one size disagreed"),
  },
  {
    planted:
      'an InternalConsistencyError behind a ConnectionError of kind "transport"',
    code: 70,
    plant: () =>
      new ConnectionError("the message send failed", "transport", {
        cause: new InternalConsistencyError("a send ran before synchronize"),
      }),
  },
  {
    planted: "a ProtocolRefusalError",
    code: 76,
    plant: () => new ProtocolRefusalError("linkage terms are incompatible"),
  },
  {
    planted:
      'a ProtocolRefusalError behind a ConnectionError of kind "transport"',
    code: 76,
    plant: () =>
      new ConnectionError("the message poll failed", "transport", {
        cause: new ProtocolRefusalError("the partner runs another wire format"),
      }),
  },
  {
    planted: 'a ConnectionError of kind "protocol"',
    code: 76,
    plant: () =>
      new ConnectionError("the partner sent a malformed frame", "protocol"),
  },
  {
    planted: "a PeerAbortError",
    code: 76,
    plant: () => new PeerAbortError(),
  },
  {
    planted: 'a PeerAbortError behind a ConnectionError of kind "transport"',
    code: 76,
    plant: () =>
      new ConnectionError("the message poll failed", "transport", {
        cause: new PeerAbortError(),
      }),
  },
  {
    planted: "a ReceiptVerificationError",
    code: 76,
    plant: () =>
      new ReceiptVerificationError("partner certificate is not trusted"),
  },
  {
    planted: 'a ConnectionError of kind "closed"',
    code: 69,
    plant: () => new ConnectionError("the wait was cancelled", "closed"),
  },
  {
    planted: "an InputNotFoundError",
    code: 66,
    plant: () => new InputNotFoundError("in.csv does not exist"),
  },
  {
    planted:
      'an InputNotFoundError behind a ConnectionError of kind "transport"',
    code: 66,
    plant: () =>
      new ConnectionError("the message send failed", "transport", {
        cause: new InputNotFoundError("in.csv does not exist"),
      }),
  },
  {
    planted: "an Error annotated with its own exit code",
    code: PERSISTENCE_LOSS_EXIT_CODE,
    plant: () =>
      withExitCode(
        new Error("the result file did not reach disk"),
        PERSISTENCE_LOSS_EXIT_CODE,
      ),
  },
  {
    planted: "a wrap of an Error annotated with its own exit code",
    code: PERSISTENCE_LOSS_EXIT_CODE,
    plant: () =>
      new Error("the run failed", {
        cause: withExitCode(
          new Error("the result file did not reach disk"),
          PERSISTENCE_LOSS_EXIT_CODE,
        ),
      }),
  },
  {
    planted:
      "an Error annotated with its own exit code, behind a transport wrap",
    code: PERSISTENCE_LOSS_EXIT_CODE,
    plant: () =>
      new ConnectionError("the message send failed", "transport", {
        cause: withExitCode(
          new Error("the result file did not reach disk"),
          PERSISTENCE_LOSS_EXIT_CODE,
        ),
      }),
  },
  {
    planted: "a plain Error",
    code: 69,
    plant: () => new Error("something the boundary cannot classify"),
  },
];
