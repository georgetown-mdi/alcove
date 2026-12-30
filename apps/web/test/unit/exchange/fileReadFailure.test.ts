import { describe, expect, test } from "vitest";

import { InvitationFileError } from "@psi/invitation";
import { fileReadFailureMessage } from "@exchange/fileReadFailure";
import { mintFailureAlert } from "@exchange/mintFailure";

const GONE =
  "The file may have been moved or deleted since you chose it. Choose it again.";

describe("a chosen file that could not be read", () => {
  test.each([
    ["the stream over it fails", new TypeError("network error")],
    [
      "it is not found",
      new DOMException("A requested file could not be found.", "NotFoundError"),
    ],
    [
      "it changed or cannot be opened",
      new DOMException("The file could not be read.", "NotReadableError"),
    ],
  ])("says what may have happened and what to do where %s", (_case, error) => {
    expect(fileReadFailureMessage(error)).toBe(GONE);
  });

  test("keeps the parser's words for a fault in what the file holds", () => {
    expect(fileReadFailureMessage(new Error("line 3 has 4 fields"))).toBe(
      "line 3 has 4 fields",
    );
  });

  test("sends the person back to the file step from a later one", () => {
    const error = new InvitationFileError({
      kind: "unreadable",
      cause: new TypeError("network error"),
    });
    expect(mintFailureAlert(error, "save")).toEqual({
      title: "Could not read your file",
      message:
        "The file may have been moved or deleted since you chose it. Go back " +
        "to Your file and choose it again.",
    });
  });
});
