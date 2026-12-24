import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, test } from "vitest";
import type { Arguments } from "yargs";
import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";
import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";

import { applyConnectionOverrides } from "../../../src/config";
import { LocalFSClient } from "../../../src/connection/localFSClient";
import {
  INACTIVITY_TIMEOUT_FLAG,
  inactivityTimeoutGuidance,
} from "../../../src/connection/timeoutGuidance";
import {
  connectionOverridesFrom,
  parseCommonBootstrapArgs,
} from "../../../src/optionDefinitions";

const occurrences = (text: string, key: string): number =>
  text.split(key).length - 1;

let directory: string | undefined;

afterEach(async () => {
  if (directory !== undefined)
    await fs.rm(directory, { recursive: true, force: true });
  directory = undefined;
});

test("the guidance names the setting only when the message does not", () => {
  expect(inactivityTimeoutGuidance("setting")).not.toContain(
    INACTIVITY_TIMEOUT_KEY,
  );
  expect(inactivityTimeoutGuidance("setting")).toContain("raise that limit");
  expect(inactivityTimeoutGuidance("unnamed")).toContain(
    `raise ${INACTIVITY_TIMEOUT_KEY} under connection.options`,
  );
});

test("the guidance names the flag alongside the setting", () => {
  for (const limit of ["setting", "unnamed"] as const)
    expect(inactivityTimeoutGuidance(limit)).toContain(
      "run again with a longer --inactivity-timeout, or raise",
    );
});

const REPLACES_LONGER_WAIT =
  "; a value set either way also replaces the longer wait during matching, " +
  "so set it at least that long";

test("a file-sync run at the default is told a set value replaces the longer wait", () => {
  for (const limit of ["setting", "unnamed"] as const) {
    expect(inactivityTimeoutGuidance(limit, true)).toBe(
      inactivityTimeoutGuidance(limit) + REPLACES_LONGER_WAIT,
    );
    expect(inactivityTimeoutGuidance(limit)).not.toContain("replaces");
  }
  expect(inactivityTimeoutGuidance("record counts", true)).toBe(
    inactivityTimeoutGuidance("record counts"),
  );
});

test("for a wait set from the record counts, the guidance asks for a value longer than it", () => {
  expect(inactivityTimeoutGuidance("record counts")).toBe(
    "If the partner or server is only slow, run again with an " +
      "--inactivity-timeout longer than that wait, or set " +
      "inactivity_timeout_ms to a longer wait under connection.options in " +
      "the configuration",
  );
});

test("a limit the configuration sets under the record counts' wait is to be removed or raised", () => {
  const source = "setting under record counts";
  expect(inactivityTimeoutGuidance(source, false, true)).toBe(
    "If the partner or server is only slow, remove inactivity_timeout_ms " +
      "under connection.options in the configuration, or raise it",
  );
  // The flag's limit, and any limit on webrtc.
  expect(inactivityTimeoutGuidance(source)).toBe(
    inactivityTimeoutGuidance("setting"),
  );
  // Removing the line would lengthen no other wait.
  for (const limit of ["setting", "unnamed"] as const)
    expect(inactivityTimeoutGuidance(limit, false, true)).toBe(
      inactivityTimeoutGuidance(limit),
    );
});

test("the flag the guidance names is the one that sets the setting", () => {
  const parsed = parseCommonBootstrapArgs({
    _: [],
    $0: "alcove",
    [INACTIVITY_TIMEOUT_FLAG.replace(/^--/, "")]: "90s",
  } as unknown as Arguments);
  expect(
    applyConnectionOverrides(
      { channel: "filedrop", path: "/mnt/share/drop" },
      connectionOverridesFrom(parsed),
    ).options?.inactivityTimeoutMs,
  ).toBe(90_000);
});

test("a file-sync timeout failure names inactivity_timeout_ms once", async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "timeout-guidance-"));
  const client = new LocalFSClient();
  const conn = new FileSyncConnection(client, {
    verbose: -1,
    inactivityTimeoutGuidance: (limit) => inactivityTimeoutGuidance(limit),
  });
  await conn.open({
    channel: "filedrop",
    path: directory,
    options: { inactivityTimeoutMs: 50 },
  });
  conn.peerId = "stub-peer";
  client.put = () => new Promise<void>(() => {});
  const failure = await conn.send({ first: true }).then(
    () => undefined,
    (err: unknown) => err,
  );
  const message = String(failure);
  expect(message).toContain(`(the limit ${INACTIVITY_TIMEOUT_KEY} sets)`);
  expect(message).toContain(inactivityTimeoutGuidance("setting"));
  expect(occurrences(message, INACTIVITY_TIMEOUT_KEY)).toBe(1);
  await conn.close();
});
