import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { MAX_WORKING_FOLDER_LENGTH } from "@alcove/console-job-api/workingFolder";

import {
  CHOOSE_FOLDER_OPTION,
  openFolderDialog,
  setNativeWorkingFolder,
} from "../../../src/server/nativeWorkingFolder";

import {
  enableJobApi,
  resetConsoleServerTests,
  scratchDir,
  send,
  startServer,
} from "./serverHarness";

import type { NativeWorkingFolder } from "../../../src/server/nativeWorkingFolder";

// The dialog's launcher here is a script. What Windows shows is the launcher's
// own, `native/windows/launcher/alcove.c`.

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const REQUESTS = [
  { method: "GET", path: "/api/jobs/working-folder" },
  {
    method: "PUT",
    path: "/api/jobs/working-folder",
    body: JSON.stringify({ folder: "/other" }),
  },
  { method: "POST", path: "/api/jobs/working-folder/dialog" },
];

afterEach(resetConsoleServerTests);

/** A launcher that runs `script`, with the arguments it was given in "$@". */
function stubLauncher(script: string): string {
  const launcher = path.join(scratchDir("folder-dialog"), "alcove");
  fs.writeFileSync(launcher, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return launcher;
}

const choose = (script: string, signal = new AbortController().signal) =>
  openFolderDialog(stubLauncher(script), "/start folder", signal);

describe("the folder dialog", () => {
  test("is given the folder to open at, and answers the path printed", async () => {
    expect(await choose(`printf '%s|' "$@"`)).toEqual({
      status: "chosen",
      folder: `${CHOOSE_FOLDER_OPTION}|/start folder|`,
    });
    expect(await choose("printf '/caf\\303\\251 '")).toEqual({
      status: "chosen",
      folder: "/caf\u00e9 ",
    });
  });

  test("that prints nothing was cancelled", async () => {
    expect(await choose("exit 0")).toEqual({ status: "cancelled" });
  });

  test("that fails, or is not there, failed", async () => {
    expect(await choose("echo /partial; exit 1")).toEqual({ status: "failed" });
    expect(
      await openFolderDialog(
        path.join(scratchDir("no-launcher"), "alcove"),
        "/",
        new AbortController().signal,
      ),
    ).toEqual({ status: "failed" });
  });

  test("is closed by its signal", async () => {
    const stop = new AbortController();
    const choice = choose("exec sleep 20", stop.signal);
    stop.abort();
    expect(await choice).toEqual({ status: "failed" });
  });

  test("is asked for by the option the launcher reads", () => {
    expect(
      fs.readFileSync(
        path.join(REPO_ROOT, "native/windows/launcher/alcove.c"),
        "utf8",
      ),
    ).toContain(`L"${CHOOSE_FOLDER_OPTION}"`);
  });
});

describe("the working folder routes", () => {
  test("answer 404 on a console the native launcher did not start", async () => {
    enableJobApi();
    const port = await startServer();
    for (const request of REQUESTS)
      expect((await send(port, request)).status, request.method).toBe(404);
  });

  test("refuse a foreign Host or Origin, and a body that names no path", async () => {
    const calls: Array<string> = [];
    const folder: NativeWorkingFolder = {
      report: () => {
        calls.push("report");
        return { folder: "/work" };
      },
      change: () => {
        calls.push("change");
        return Promise.resolve({ status: "changed" });
      },
      choose: () => {
        calls.push("choose");
        return Promise.resolve({ status: "cancelled" });
      },
    };
    setNativeWorkingFolder(folder);
    enableJobApi();
    const port = await startServer();
    for (const request of REQUESTS)
      for (const name of ["host", "origin"])
        expect(
          (
            await send(port, {
              ...request,
              headers: {
                [name]: `${name === "origin" ? "http://" : ""}attacker.example`,
              },
            })
          ).status,
        ).toBe(403);
    for (const [body, status] of [
      ["{", 400],
      ["{}", 400],
      ['{"folder":"/other","more":1}', 400],
      [
        JSON.stringify({ folder: "a".repeat(MAX_WORKING_FOLDER_LENGTH + 1) }),
        400,
      ],
      ["a".repeat(7 * MAX_WORKING_FOLDER_LENGTH), 413],
    ] as const)
      expect((await send(port, { ...REQUESTS[1], body })).status).toBe(status);
    expect(calls).toEqual([]);
  });
});
