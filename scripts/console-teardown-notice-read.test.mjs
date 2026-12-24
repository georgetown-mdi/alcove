import { once } from "node:events";
import { PassThrough } from "node:stream";

import { formatLogPrefix } from "@alcove/untrusted-text/logger";
import { expect, test } from "vitest";

import { teardownCeilingNotice } from "../apps/cli/src/transportTeardown.ts";
import { attachStderrTail } from "../apps/console/src/jobs/cliDriver.ts";

// The notice the CLI composes is one the console reads as left files. Here
// because neither app's tests may import the other's source.

/** What the console reads off a child that logged `message` as an error. */
async function readAsLogged(message) {
  const stderr = new PassThrough();
  const tail = attachStderrTail({ stderr });
  const ended = once(stderr, "end");
  const prefix = formatLogPrefix(new Date().toISOString(), "error", "protocol");
  stderr.end(`${prefix} ${message}\n`);
  await ended;
  return tail.read();
}

test.each([
  ["sftp", false, true],
  ["filedrop", false, true],
  ["sftp", true, false],
  ["webrtc", false, false],
])(
  "the %s teardown notice with retainFiles %s reports left files: %s",
  async (channel, retainFiles, filesLeft) => {
    const notice = teardownCeilingNotice(
      { finished: false, elapsedMs: 90_000, heldBy: ["TCPSocketWrap"] },
      { channel, retainFiles, outputsWritten: true },
    );
    expect((await readAsLogged(notice)).transportTeardownOverran).toBe(
      filesLeft,
    );
  },
);
