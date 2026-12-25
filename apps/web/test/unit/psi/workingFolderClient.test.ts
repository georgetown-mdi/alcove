import { describe, expect, test } from "vitest";

import {
  changeWorkingFolder,
  chooseWorkingFolder,
  fetchWorkingFolder,
} from "@psi/jobClient/workingFolderClient";
import { WORKING_FOLDER_REFUSALS } from "@alcove/console-job-api/workingFolder";

const FOLDER = "C:\\Exchanges\\County";

function answering(body: unknown, status = 200): typeof fetch {
  return () => Promise.resolve(new Response(JSON.stringify(body), { status }));
}

const failing: typeof fetch = () => Promise.reject(new TypeError("offline"));

describe("the working folder", () => {
  test.each<[string, typeof fetch, unknown]>([
    ["a folder", answering({ folder: FOLDER }), { folder: FOLDER }],
    [
      "a folder in place of a missing one",
      answering({ folder: FOLDER, missingFolder: "E:\\" }),
      { folder: FOLDER, missingFolder: "E:\\" },
    ],
    [
      "a console whose folder the page does not change",
      answering({}),
      undefined,
    ],
    ["a refusal of the request", answering({}, 404), undefined],
    ["an answer naming none", answering({ folder: 1 }), undefined],
    ["no answer", failing, undefined],
  ])("reads %s", async (_name, fetchImpl, expected) => {
    expect(await fetchWorkingFolder(fetchImpl)).toEqual(expected);
  });
});

describe("a change", () => {
  const address = "http://127.0.0.1:3001";

  test.each<[string, typeof fetch, unknown]>([
    ["made", answering({ status: "changed" }), { status: "changed" }],
    [
      "to a folder another console works in",
      answering({ status: "console-running", address }),
      { status: "console-running", address },
    ],
    ...WORKING_FOLDER_REFUSALS.map(
      (reason): [string, typeof fetch, unknown] => [
        `refused as ${reason}`,
        answering({ status: "refused", reason }),
        { status: "refused", reason },
      ],
    ),
    [
      "whose console has an address that is not http",
      answering({ status: "console-running", address: "javascript:alert(1)" }),
      { status: "error" },
    ],
    [
      "refused for a reason not known here",
      answering({ status: "refused", reason: "other" }),
      { status: "error" },
    ],
    [
      "the server failed",
      answering({ status: "changed" }, 500),
      { status: "error" },
    ],
    ["not answered", failing, { status: "error" }],
  ])("%s reads as its outcome", async (_name, fetchImpl, expected) => {
    expect(await changeWorkingFolder(FOLDER, fetchImpl)).toEqual(expected);
  });
});

describe("the folder dialog", () => {
  test.each<[string, typeof fetch, unknown]>([
    [
      "a folder picked",
      answering({ status: "chosen", folder: FOLDER }),
      { status: "chosen", folder: FOLDER },
    ],
    ["a cancel", answering({ status: "cancelled" }), { status: "cancelled" }],
    ["a failure", answering({ status: "failed" }), { status: "failed" }],
    [
      "a choice of nothing",
      answering({ status: "chosen" }),
      { status: "failed" },
    ],
    ["no answer", failing, { status: "error" }],
    ["a server failure", answering({}, 500), { status: "error" }],
  ])("reads %s", async (_name, fetchImpl, expected) => {
    const { signal } = new AbortController();
    expect(await chooseWorkingFolder(signal, fetchImpl)).toEqual(expected);
  });
});
