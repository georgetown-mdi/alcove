import { describe, expect, test } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";

import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { runPoller } from "@alcove/file-sync/testing/fileSyncConnectionFixture";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

describe.each([
  ["plain delete mode", {}],
  ["lockless rendezvous", { lockless_rendezvous: true }],
  [
    "retain mode",
    {
      lockless_rendezvous: true,
      timestamp_in_filename: true,
      retain_files: true,
    },
  ],
])("an exchange completes past unexpected files on %s", (_mode, modeKeys) => {
  // Configurations written while `unexpected_files` was a setting still hold it.
  test.each([
    ["no earlier setting", {}],
    ["unexpected_files: error", { unexpected_files: "error" }],
    ["unexpected_files: warn", { unexpected_files: "warn" }],
    ["unexpected_files: ignore", { unexpected_files: "ignore" }],
  ])("with %s in the configuration", async (_setting, settingKeys) => {
    const { connection: config } = parseExchangeSpec({
      connection: {
        channel: "filedrop",
        path: "/test",
        options: { ...modeKeys, ...settingKeys },
      },
      linkage_terms: getDefaultLinkageTerms("Agency A"),
    });
    if (config.channel !== "filedrop")
      throw new Error("expected a filedrop connection");

    const files = new Map<string, Buffer>();
    const received: unknown[] = [];
    const [, logs] = await withCapturedLogs(async () => {
      const [connA, connB] = await Promise.all(
        [0, 1].map(async () => {
          const conn = new FileSyncConnection(
            makeMockClient({ files }).client,
            {
              pollingFrequency: 5,
              verbose: -1,
            },
          );
          await conn.open(config);
          return conn;
        }),
      );
      await Promise.all([connA.synchronize(), connB.synchronize()]);

      let resolveAll!: () => void;
      const allReceived = new Promise<void>((r) => (resolveAll = r));
      connB.on("data", (message) => {
        received.push(message);
        if (received.length === 2) resolveAll();
      });
      const sending = (async () => {
        await connA.send({ n: 1 });
        files.set("/test/notes.txt", Buffer.from("x"));
        files.set("/test/other-20260101T000000-000-7.json", Buffer.alloc(7));
        await connA.send({ n: 2 });
      })();
      await runPoller(connB, allReceived);
      await sending;
      await Promise.all([connA.close(), connB.close()]);
    });

    expect(received).toEqual([{ n: 1 }, { n: 2 }]);
    const warnings = logs.map((entry) => entry.message);
    for (const name of ["notes.txt", "other-20260101T000000-000-7.json"]) {
      expect(warnings.filter((w) => w.includes(name))).toHaveLength(1);
      expect(files.has(`/test/${name}`)).toBe(true);
    }
  });
});
