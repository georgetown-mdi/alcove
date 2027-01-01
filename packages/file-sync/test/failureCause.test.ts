import { describe, expect, test } from "vitest";

import { bilateralMismatch } from "../src/fileSyncRendezvous.ts";
import {
  BilateralModeMismatchError,
  ConnectionError,
} from "@alcove/errors/errors";
import { classifyFailure } from "@alcove/connection/failureClass";
import {
  failureCauseOf,
  failureCauseSentence,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  unreadMessagesOverLimitError,
} from "@alcove/failure-causes/failureCause";

describe("the failure-cause catalog", () => {
  test("a file-handling mismatch is the hello's refusal stating the sentence, its setting the one compared first", () => {
    const hello = {
      retainFiles: true,
      locklessRendezvous: true,
    } as Parameters<typeof bilateralMismatch>[0];
    const location = { channel: "sftp", separateFolders: false } as const;
    const both = bilateralMismatch(
      hello,
      { retainFiles: false, locklessRendezvous: false },
      location,
    );
    expect(both).toBeInstanceOf(BilateralModeMismatchError);
    expect(failureCauseOf(both)).toEqual({
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: false,
      channel: "sftp",
    });
    expect(both?.message).toBe(failureCauseSentence(failureCauseOf(both)!));
    expect(
      failureCauseOf(
        bilateralMismatch(
          hello,
          { retainFiles: true, locklessRendezvous: false },
          location,
        ),
      ),
    ).toEqual({
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
      channel: "sftp",
    });
    expect(
      bilateralMismatch(
        hello,
        { retainFiles: true, locklessRendezvous: true },
        location,
      ),
    ).toBeUndefined();
  });

  test("unread messages over a bound are a transport failure, which a retry can get past, stating the sentence", () => {
    const error = unreadMessagesOverLimitError({
      limit: "messages",
      limitMessages: 1_024,
    });
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.kind).toBe("transport");
    expect(classifyFailure(error)).toBe("unavailable");
    expect(failureCauseOf(error)).toEqual({
      kind: "unread-messages-over-limit",
      limit: "messages",
      limitMessages: 1_024,
    });
    expect(error.message).toBe(failureCauseSentence(failureCauseOf(error)!));
    expect(UNREAD_MESSAGES_OVER_LIMIT_REMEDY).toBe(
      "Run the exchange again when this device is less busy, or on a faster device.",
    );
  });
});
