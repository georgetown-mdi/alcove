import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";

import {
  getDefaultLinkageTerms,
  parseExchangeSpec,
  parseSensitiveYaml,
  snakeizeKeys,
} from "@alcove/core";

import type { WarningEventPartnerCertificateMove } from "@alcove/cli-contract";

import { persistPartnerCertificateMove } from "../../src/config";
import { partnerCertificateMoveHandlers } from "../../src/protocol";

import type { EventStreamEmitter } from "../../src/eventStream";

// A pin a verified succession moved is recorded by compare-and-set against the
// predecessor, with the replaced fingerprint kept beside it in the same write,
// and a write that does not happen leaves the file as it was and tells the
// operator how to record the move (docs/spec/SIGNED_RECEIPT.md, "Where the
// moved pin is recorded" and "Where the moved pin cannot be recorded").

const PREDECESSOR = "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg";
const SUCCESSOR = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
const EARLIER = `${"C".repeat(42)}A`;
const MOVE = { predecessor: PREDECESSOR, successor: SUCCESSOR };

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-pin-move-"));
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A certificate-mode configuration with the operator's own comments. */
function configSource(signingLines: Array<string>): string {
  const terms = YAML.stringify({
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Agency A")),
  });
  return [
    "# hand-authored config",
    "connection:",
    "  channel: filedrop",
    "  path: /srv/drop # the shared folder",
    "signing:",
    "  mode: certificate # signed receipts",
    "  identity_file: /run/signing/alcove-signing-identity.json",
    ...signingLines,
    terms,
  ].join("\n");
}

function writeConfig(signingLines: Array<string>): string {
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configPath, configSource(signingLines));
  return configPath;
}

/** The file read as every command that loads the configuration reads it. */
function loaded(configPath: string) {
  return parseExchangeSpec(
    parseSensitiveYaml(fs.readFileSync(configPath, "utf8"), "alcove.yaml"),
  );
}

describe("persistPartnerCertificateMove", () => {
  test("replaces the pin and writes the replaced fingerprint in one write, keeping the operator's comments", () => {
    const configPath = writeConfig([`  partner_fingerprint: ${PREDECESSOR}`]);
    expect(
      persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
    ).toEqual({ recorded: true });
    expect(loaded(configPath).signing).toEqual({
      mode: "certificate",
      identityFile: "/run/signing/alcove-signing-identity.json",
      partnerFingerprint: SUCCESSOR,
      partnerPredecessor: {
        fingerprint: PREDECESSOR,
        replacedOn: "2026-12-14",
      },
    });
    const raw = fs.readFileSync(configPath, "utf8");
    expect(raw).toContain("# hand-authored config");
    expect(raw).toContain("mode: certificate # signed receipts");
    expect(raw).toContain("path: /srv/drop # the shared folder");
  });

  test("names the replaced fingerprint it drops for the new one", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PREDECESSOR}`,
      "  partner_predecessor:",
      `    fingerprint: ${EARLIER}`,
      "    replaced_on: 2026-01-02",
    ]);
    expect(
      persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
    ).toEqual({ recorded: true, dropped: EARLIER });
    expect(loaded(configPath).signing?.partnerPredecessor).toEqual({
      fingerprint: PREDECESSOR,
      replacedOn: "2026-12-14",
    });
  });

  test("writes nothing where the pin on file is no longer the predecessor", () => {
    const configPath = writeConfig([`  partner_fingerprint: ${EARLIER}`]);
    const before = fs.readFileSync(configPath, "utf8");
    expect(
      persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
    ).toEqual({ recorded: false, reason: "pinChanged" });
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test("writes nothing where the file holds no pin", () => {
    const configPath = writeConfig([]);
    const before = fs.readFileSync(configPath, "utf8");
    expect(
      persistPartnerCertificateMove(configPath, MOVE, "2026-12-14").recorded,
    ).toBe(false);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test("writes nothing where an anchor is on the signing block", () => {
    const configPath = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      configSource([`  partner_fingerprint: &pin ${PREDECESSOR}`]),
    );
    const before = fs.readFileSync(configPath, "utf8");
    expect(
      persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
    ).toEqual({ recorded: false, reason: "writeFailed" });
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test.each([
    ["a non-mapping value", ["  partner_predecessor: not-a-mapping"]],
    [
      "a malformed fingerprint",
      [
        "  partner_predecessor:",
        "    fingerprint: too-short",
        "    replaced_on: 2026-01-02",
      ],
    ],
    [
      "a malformed date",
      [
        "  partner_predecessor:",
        `    fingerprint: ${EARLIER}`,
        "    replaced_on: 2026-02-30",
      ],
    ],
    [
      "a missing member",
      ["  partner_predecessor:", `    fingerprint: ${EARLIER}`],
    ],
    [
      "an extra member",
      [
        "  partner_predecessor:",
        `    fingerprint: ${EARLIER}`,
        "    replaced_on: 2026-01-02",
        "    note: kept",
      ],
    ],
    ["an empty value", ["  partner_predecessor:"]],
  ])(
    "writes nothing where the file holds %s as its predecessor, and reports the file as changed",
    (_shape, predecessorLines) => {
      const configPath = writeConfig([
        `  partner_fingerprint: ${PREDECESSOR}`,
        ...predecessorLines,
      ]);
      const before = fs.readFileSync(configPath, "utf8");
      expect(
        persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
      ).toEqual({ recorded: false, reason: "pinChanged" });
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    },
  );

  test("records the move over a predecessor written in its camelCase spelling", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PREDECESSOR}`,
      "  partner_predecessor:",
      `    fingerprint: ${EARLIER}`,
      "    replacedOn: 2026-01-02",
    ]);
    expect(
      persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
    ).toEqual({ recorded: true, dropped: EARLIER });
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves a read-only configuration file byte-identical, mode included, and reports the write as failed (skipped as root, where a read-only file is still writable)",
    () => {
      const configPath = writeConfig([`  partner_fingerprint: ${PREDECESSOR}`]);
      fs.chmodSync(configPath, 0o444);
      const before = fs.readFileSync(configPath, "utf8");
      expect(
        persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
      ).toEqual({ recorded: false, reason: "writeFailed" });
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o444);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "writes nothing on a read-only mount (skipped where a directory cannot be made read-only for its owner)",
    () => {
      const configPath = writeConfig([`  partner_fingerprint: ${PREDECESSOR}`]);
      const before = fs.readFileSync(configPath, "utf8");
      fs.chmodSync(dir, 0o500);
      expect(
        persistPartnerCertificateMove(configPath, MOVE, "2026-12-14"),
      ).toEqual({ recorded: false, reason: "writeFailed" });
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    },
  );
});

describe("partnerCertificateMoveHandlers", () => {
  function handlers(configPath: string) {
    const lines: Array<{ level: "info" | "warn"; text: string }> = [];
    const events: Array<{
      source: string;
      message: string;
      move: WarningEventPartnerCertificateMove;
    }> = [];
    const emitter = {
      partnerCertificateMove: (
        source: string,
        message: string,
        move: WarningEventPartnerCertificateMove,
      ) => events.push({ source, message, move }),
    } as unknown as EventStreamEmitter;
    const callbacks = partnerCertificateMoveHandlers(
      configPath,
      {
        info: (text: string) => lines.push({ level: "info", text }),
        warn: (text: string) => lines.push({ level: "warn", text }),
      } as never,
      (fn) => fn(emitter),
      () => new Date("2026-12-14T23:30:00Z"),
    );
    return { callbacks, lines, events };
  }

  test("a recorded move states both fingerprints and the one it dropped, under its own source", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PREDECESSOR}`,
      "  partner_predecessor:",
      `    fingerprint: ${EARLIER}`,
      "    replaced_on: 2026-01-02",
    ]);
    const { callbacks, lines, events } = handlers(configPath);
    expect(callbacks.onPartnerCertificateMoved(MOVE)).toBe(true);
    expect(loaded(configPath).signing?.partnerPredecessor?.replacedOn).toBe(
      "2026-12-14",
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.source).toBe("partnerCertificateMoved");
    expect(events[0]!.move).toEqual({ ...MOVE, dropped: EARLIER });
    for (const text of [events[0]!.message, lines[0]!.text]) {
      expect(text).toContain(SUCCESSOR);
      expect(text).toContain(PREDECESSOR);
      expect(text).toContain(EARLIER);
      expect(text).toContain("signing.partner_predecessor");
    }
    expect(lines.map((line) => line.level)).toEqual(["info"]);
  });

  test.each([
    [
      "a pin that changed",
      [`  partner_fingerprint: ${EARLIER}`],
      "certificate",
    ],
    ["a pin that was removed", [], "certificate"],
    [
      "a signing mode that changed",
      [`  partner_fingerprint: ${PREDECESSOR}`],
      "none",
    ],
  ])(
    "a move the file did not take, over %s, says the signing settings no longer name the certificate and sends the operator to the change first",
    (_cause, signingLines, mode) => {
      const configPath = writeConfig(signingLines);
      fs.writeFileSync(
        configPath,
        fs
          .readFileSync(configPath, "utf8")
          .replace("mode: certificate", `mode: ${mode}`),
      );
      const before = fs.readFileSync(configPath, "utf8");
      const { callbacks, lines, events } = handlers(configPath);
      expect(callbacks.onPartnerCertificateMoved(MOVE)).toBe(false);
      expect(events).toEqual([]);
      callbacks.onPartnerCertificateMoveUnrecorded(MOVE);
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
      expect(events).toHaveLength(1);
      expect(events[0]!.source).toBe("partnerCertificateMoveUnrecorded");
      expect(events[0]!.move).toEqual(MOVE);
      const message = events[0]!.message;
      expect(message).toContain(
        `the signing settings in ${configPath} no longer name the ` +
          "certificate your partner moved from.",
      );
      expect(message).not.toContain("changed during this run");
      expect(message).toContain(`Replaced fingerprint: ${PREDECESSOR}.`);
      expect(message).toContain(`New fingerprint: ${SUCCESSOR}.`);
      expect(message).toContain(
        "Check the change to those settings first. If it was not " +
          `deliberate, set signing.partner_fingerprint in that file to ` +
          `${SUCCESSOR}, and signing.partner_predecessor to fingerprint: ` +
          `${PREDECESSOR} and replaced_on: 2026-12-14.`,
      );
      expect(lines.map((line) => line.level)).toEqual(["warn"]);
    },
  );

  test("a move whose file could not be written says so, and states the settings to set", () => {
    const configPath = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      configSource([`  partner_fingerprint: &pin ${PREDECESSOR}`]),
    );
    const { callbacks, events } = handlers(configPath);
    expect(callbacks.onPartnerCertificateMoved(MOVE)).toBe(false);
    callbacks.onPartnerCertificateMoveUnrecorded(MOVE);
    const message = events[0]!.message;
    expect(message).toContain(
      `The change could not be recorded in ${configPath}, so its pin is ` +
        "unchanged.",
    );
    expect(message).toContain(
      `To record the change, set signing.partner_fingerprint in that file ` +
        `to ${SUCCESSOR}, and signing.partner_predecessor to fingerprint: ` +
        `${PREDECESSOR} and replaced_on: 2026-12-14.`,
    );
  });
});
