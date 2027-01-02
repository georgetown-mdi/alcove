import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  BESIDE_CONFIGURATION_IDENTITY_FILE_NAME,
  locateSigningIdentity,
  SIGNING_IDENTITY_FILE_NAME,
} from "@alcove/cli-contract/signing-identity-location";
import { getLogger } from "@alcove/untrusted-text/logger";
import type { ConnectionEndpoint } from "@alcove/exchange-file/invitation";
import { resolveNamedFile } from "@alcove/party-files/signingIdentityLocation";

import { connectionFromURL } from "../../src/connectionFromUrl";
import {
  checkFiledropDirectory,
  LocalFSClient,
} from "../../src/connection/localFSClient";
import { runMountChecks } from "../../src/doctor/mount";
import { preflightKeyFilePath } from "../../src/keyFilePreflight";
import { applyEndpointSplitDirectories } from "../../src/invitationEndpoint";
import {
  preflightOutputFolder,
  resultFilePath,
  runFilesInSharedFolderWarnings,
} from "../../src/resultFile";
import { writeExchangeOutputs } from "../../src/run/outputs";
import { useOlderRealpathSync } from "../olderRealpath";

const CREATED_AT = "2026-01-02T03:04:05.000Z";

const silentLog = getLogger("named-folder-joins-test");
silentLog.setLevel("silent");

// In every test `alias` is a link to `a/b`, so the system reads `alias/..` as
// `a`, and the text reads it as the folder holding `alias`.
describe.skipIf(process.platform === "win32")(
  "a name joined onto a folder whose .. follows a link",
  () => {
    let dir: string;
    let linked: string;
    let throughAlias: string;
    let restoreRealpath: () => void;

    const read = (file: string): string => fs.readFileSync(file, "utf8");

    beforeEach(() => {
      dir = fs.realpathSync.native(
        fs.mkdtempSync(path.join(os.tmpdir(), "alcove-named-folder-")),
      );
      linked = path.join(dir, "a");
      fs.mkdirSync(path.join(linked, "b"), { recursive: true });
      fs.symlinkSync(path.join(linked, "b"), path.join(dir, "alias"));
      throughAlias = `${dir}${path.sep}alias${path.sep}..`;
      restoreRealpath = useOlderRealpathSync();
    });

    afterEach(() => {
      restoreRealpath();
      vi.restoreAllMocks();
      fs.chmodSync(dir, 0o700);
      fs.chmodSync(linked, 0o700);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test.each([
      { link: "out of", inShared: false },
      { link: "into", inShared: true },
    ])(
      "warns about an output folder a link leads $link the shared folder only " +
        "where the result is written there",
      ({ inShared }) => {
        const shared = path.join(dir, "s");
        const elsewhere = path.join(dir, "else");
        fs.mkdirSync(path.join(shared, "sub"), { recursive: true });
        fs.mkdirSync(path.join(elsewhere, "b"), { recursive: true });
        const link = inShared ? path.join(dir, "in") : path.join(shared, "out");
        fs.symlinkSync(path.join(inShared ? shared : elsewhere, "sub"), link);
        if (!inShared) fs.mkdirSync(path.join(elsewhere, "sub"));
        const output = `${link}${path.sep}..`;

        preflightOutputFolder(output, silentLog);
        const warnings = runFilesInSharedFolderWarnings({
          connection: { channel: "filedrop", path: shared },
          output,
          writeRecord: true,
          keyFilePath: undefined,
        });
        const written = resultFilePath(output, CREATED_AT);
        fs.writeFileSync(written, "result");

        const folder = inShared ? shared : elsewhere;
        expect(read(path.join(folder, path.basename(written)))).toBe("result");
        expect(warnings).toHaveLength(inShared ? 1 : 0);
      },
    );

    test("writes the result, record, keys and receipt in one folder and reports their paths there", async () => {
      const outcome = {
        associationTable: [[], []],
        partnerPayload: { columns: [], rows: [], rowIndices: [] },
        audit: {
          record: { createdAt: CREATED_AT, outcome: "completed" },
          keys: { version: "alcove-exchange-keys/v1", salts: {} },
        },
        signedReceipt: {
          version: "alcove-signed-receipt/v1",
          content: {},
          initiator: {},
          responder: {},
        },
      };
      const delivered = await writeExchangeOutputs({
        outcome: outcome as never,
        prepared: { rawRows: [], metadata: [] } as never,
        output: throughAlias,
        csvDelimiter: undefined,
        writeRecord: true,
        signing: {} as never,
        loggerName: "named-folder-joins-test",
        log: silentLog,
        eventStream: undefined,
        onRecordSettled: () => {},
        onResultDelivered: () => {},
        onSaved: () => {},
        onOutputComplete: undefined,
        onRemoteFollowUp: undefined,
      });

      const stamp = "2026-01-02T03-04-05-000Z";
      expect(fs.readdirSync(linked).sort()).toEqual([
        `alcove-receipt-${stamp}.json`,
        `alcove-record-${stamp}.json`,
        `alcove-record-${stamp}.keys.json`,
        `alcove-results-${stamp}.csv`,
        "b",
      ]);
      expect(fs.readdirSync(dir).sort()).toEqual(["a", "alias"]);
      expect(delivered.result).toMatchObject({
        path: `${throughAlias}${path.sep}alcove-results-${stamp}.csv`,
      });
      expect(delivered.record).toMatchObject({
        path: `${throughAlias}${path.sep}alcove-record-${stamp}.json`,
      });
    });

    describe.skipIf(process.getuid?.() === 0)("write probes", () => {
      const checks = [
        [
          "the key file",
          () => preflightKeyFilePath(`${throughAlias}${path.sep}k`, silentLog),
        ],
        [
          "the output folder",
          () => preflightOutputFolder(throughAlias, silentLog),
        ],
      ] as const;

      test.each(checks)(
        "%s is refused where the folder the system finds is read-only",
        (_, check) => {
          fs.chmodSync(linked, 0o500);
          expect(check).toThrow("is not writable");
        },
      );

      test.each(checks)(
        "%s passes where only the folder the text names is read-only",
        (_, check) => {
          fs.chmodSync(dir, 0o500);
          expect(check).not.toThrow();
        },
      );
    });

    test("removes a stale key-file probe from the folder the system finds", () => {
      const stale = ".alcove-write-probe-1-0123abcd";
      fs.writeFileSync(path.join(linked, stale), "");
      fs.writeFileSync(path.join(dir, stale), "");
      preflightKeyFilePath(`${throughAlias}${path.sep}k`, silentLog);
      expect(fs.existsSync(path.join(linked, stale))).toBe(false);
      expect(fs.existsSync(path.join(dir, stale))).toBe(true);
    });

    test("finds the signing identity beside the configuration", () => {
      const beside = path.join(linked, BESIDE_CONFIGURATION_IDENTITY_FILE_NAME);
      fs.writeFileSync(beside, "identity");
      const found = locateSigningIdentity({
        configFile: `${throughAlias}${path.sep}alcove.yaml`,
        environment: { ALCOVE_SIGNING_DIR: path.join(dir, "unmounted") },
      });
      if (found.kind !== "located") throw new Error(found.kind);
      expect(resolveNamedFile(found.path)).toBe(beside);
    });

    test.each([
      ["ALCOVE_SIGNING_DIR", ""],
      ["XDG_CONFIG_HOME", "alcove"],
    ])(
      "keeps the signing identity in the folder %s names",
      (variable, below) => {
        const found = locateSigningIdentity({
          environment: { [variable]: throughAlias },
        });
        if (found.kind !== "located") throw new Error(found.kind);
        fs.mkdirSync(path.join(linked, below), { recursive: true });
        expect(resolveNamedFile(found.path)).toBe(
          path.join(linked, below, SIGNING_IDENTITY_FILE_NAME),
        );
      },
    );

    test("lists the files of the shared folder the system finds", async () => {
      fs.writeFileSync(path.join(linked, "message"), "1");
      const listed = await new LocalFSClient().list(throughAlias);
      expect(listed.map((file) => file.name)).toEqual(["message"]);
    });

    test("reads a missing shared folder's ancestors as the system does", async () => {
      fs.writeFileSync(path.join(dir, "file"), "not a folder");
      await expect(
        checkFiledropDirectory(
          `${throughAlias}${path.sep}file${path.sep}missing`,
        ),
      ).rejects.toThrow("does not exist (ENOENT)");
    });

    test("finds the doctor marker in the folder the system finds", () => {
      fs.writeFileSync(path.join(linked, "marker"), "token");
      const report = runMountChecks(throughAlias, {
        marker: "marker",
        token: "token",
      });
      expect(report.checks.find((check) => check.id === "marker")?.status).toBe(
        "ok",
      );
    });

    describe("a split pair from an invitation", () => {
      let share: string;

      beforeEach(() => {
        share = path.join(dir, "share");
        fs.mkdirSync(path.join(share, "sub"), { recursive: true });
        fs.symlinkSync(path.join(linked, "b"), path.join(share, "link"));
      });

      const merge = (inboundPath: string) => {
        const connection = connectionFromURL(pathToFileURL(share), {});
        const pair: ConnectionEndpoint = {
          channel: "filedrop",
          inboundPath,
          outboundPath: share,
        };
        const resolutions = [
          vi.spyOn(fs, "realpathSync"),
          vi.spyOn(fs.realpathSync, "native"),
          vi.spyOn(fs, "lstatSync"),
          vi.spyOn(fs, "statSync"),
          vi.spyOn(fs, "readlinkSync"),
        ];
        const merged = applyEndpointSplitDirectories(connection, pair);
        for (const resolution of resolutions)
          expect(resolution).not.toHaveBeenCalled();
        return merged;
      };

      test.each([
        ["the text stays inside the URL's folder", "/sub/.."],
        ["a link comes before the ..", "/link/.."],
        ["backslashes separate the ..", "\\sub\\.."],
      ])("is not taken where a path holds a .. and %s", (_, below) => {
        expect(merge(`${share}${below}`).endpointPairNotAdopted).toBeDefined();
      });

      test("is taken where neither path holds a ..", () => {
        expect(merge(`${share}/sub`).endpointPairNotAdopted).toBeUndefined();
      });
    });
  },
);
