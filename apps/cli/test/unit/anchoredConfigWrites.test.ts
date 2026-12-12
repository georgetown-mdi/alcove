import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";

import { parseExchangeSpec } from "@alcove/core";

import {
  assertRunConfigWritesUnanchored,
  clearPartnerFingerprintForInvite,
  exchangeRunConfigWrites,
  invitationRelayWrites,
  persistHostKeyFingerprint,
  persistInvitationRelay,
  persistPartnerFingerprint,
  persistTermsUpdate,
} from "../../src/config";
import { exitCodeForError } from "../../src/util/exit";

// Every in-place writer refuses a key path that meets a YAML anchor, alias, or
// merge key, as `alcove config set` does: setIn would change the shared node,
// and with it every alias of it elsewhere in the file.

const TERMS = `linkage_terms:
  version: 1.0.0
  identity: Test Party
  date: "2025-01-01"
  algorithm: psi
  linkage_strategy: cascade
  output:
    expects_output: true
    share_with_partner: false
  deduplicate: false
  linkage_fields:
    - name: ssn
      type: ssn
  linkage_keys:
    - name: SSN
      elements:
        - field: ssn
`;

const FILEDROP = `# our exchange
connection:
  channel: filedrop
  path: /mnt/share/drop
${TERMS}`;

const SFTP = `connection:
  channel: sftp
  server:
    host: sftp.example.org
    username: agency-a
    path: /drop
${TERMS}`;

const PARTNER_FP = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
const HOST_FP = `SHA256:${"A".repeat(43)}`;

let dir: string;
let configFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-anchored-writes-"));
  configFile = path.join(dir, "alcove.yaml");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The 1-based line of `text` that contains `fragment`. */
function lineOf(text: string, fragment: string): number {
  return text.split("\n").findIndex((line) => line.includes(fragment)) + 1;
}

function expectRefusedUnchanged(
  text: string,
  write: () => unknown,
  label: string,
  line: number,
): void {
  fs.writeFileSync(configFile, text);
  expect(write).toThrow(
    `uses a YAML anchor, alias, or merge key for ${label} at line ${line}, ` +
      "so alcove does not change it. Remove the anchor, alias, or merge " +
      "key on that line so each value is written out in full, then run the " +
      "command again.",
  );
  expect(fs.readFileSync(configFile, "utf8")).toBe(text);
}

function loaded(): ReturnType<typeof parseExchangeSpec> {
  return parseExchangeSpec(
    YAML.parse(fs.readFileSync(configFile, "utf8"), { merge: true }),
  );
}

describe("a pin writer", () => {
  const signing =
    "signing:\n  mode: certificate\n  identity_file: /run/signing/ours.json\n";

  test.each<[string, string, string]>([
    [
      "an anchored signing block another key aliases",
      `${FILEDROP}${signing.replace("signing:", "signing: &s")}about:\n  copy: *s\n`,
      "&s",
    ],
    [
      "a signing block written as an alias",
      `about:\n  saved: &s\n    mode: certificate\n    identity_file: /run/signing/ours.json\n${FILEDROP}signing: *s\n`,
      "signing: *s",
    ],
    [
      "an anchored empty pin another key aliases",
      `${FILEDROP}${signing}  partner_fingerprint: &p\nabout:\n  copy: *p\n`,
      "&p",
    ],
    [
      "a merge key in the signing block",
      `%YAML 1.1\n---\nabout:\n  base: &b\n    mode: certificate\n${FILEDROP}signing:\n  <<: *b\n  identity_file: /run/signing/ours.json\n`,
      "<<",
    ],
  ])("refuses %s and leaves the file unchanged", (_name, text, marker) => {
    expectRefusedUnchanged(
      text,
      () => persistPartnerFingerprint(configFile, PARTNER_FP),
      "signing.partner_fingerprint",
      lineOf(text, marker),
    );
  });

  test("records the pin in a file whose anchors are off its path", () => {
    const text =
      `${FILEDROP.replace("identity: Test Party", "identity: &who Test Party")}` +
      `${signing}about:\n  who: *who\n`;
    fs.writeFileSync(configFile, text);
    persistPartnerFingerprint(configFile, PARTNER_FP);
    const written = fs.readFileSync(configFile, "utf8");
    expect(loaded().signing?.partnerFingerprint).toBe(PARTNER_FP);
    expect(written).toContain("identity: &who Test Party");
    expect(written).toContain("  who: *who\n");
  });

  test("the host-key pin records where connection.channel is an alias, leaving it in place", () => {
    const text = `about:\n  ch: &ch sftp\n${SFTP.replace("channel: sftp", "channel: *ch")}`;
    fs.writeFileSync(configFile, text);
    persistHostKeyFingerprint(configFile, HOST_FP);
    const written = fs.readFileSync(configFile, "utf8");
    expect(loaded().connection).toMatchObject({
      channel: "sftp",
      server: { hostKeyFingerprint: HOST_FP },
    });
    expect(written).toContain("  ch: &ch sftp\n");
    expect(written).toContain("  channel: *ch\n");
  });

  test("the partner pin records where signing.mode is an alias, leaving it in place", () => {
    const text =
      `about:\n  mode: &m certificate\n${FILEDROP}` +
      "signing:\n  mode: *m\n  identity_file: /run/signing/ours.json\n";
    fs.writeFileSync(configFile, text);
    persistPartnerFingerprint(configFile, PARTNER_FP);
    const written = fs.readFileSync(configFile, "utf8");
    expect(loaded().signing).toMatchObject({
      mode: "certificate",
      partnerFingerprint: PARTNER_FP,
    });
    expect(written).toContain("  mode: &m certificate\n");
    expect(written).toContain("  mode: *m\n");
  });

  test("the host-key pin refuses an anchored value another key aliases", () => {
    const text = SFTP.replace(
      "    path: /drop\n",
      "    path: /drop\n    host_key_fingerprint: &k SHA256:old\n",
    ).concat("about:\n  copy: *k\n");
    expectRefusedUnchanged(
      text,
      () => persistHostKeyFingerprint(configFile, HOST_FP),
      "connection.server.host_key_fingerprint",
      lineOf(text, "&k"),
    );
  });

  test.each<[string, string, string, string]>([
    [
      "an anchored pin another key aliases",
      `${FILEDROP}${signing}  partner_fingerprint: &p ${PARTNER_FP}\nabout:\n  copy: *p\n`,
      "&p",
      "signing.partner_fingerprint",
    ],
    [
      "an anchored kept value another key aliases",
      `${FILEDROP}${signing}  partner_fingerprint: ${PARTNER_FP}\n  partner_fingerprint_before_invite: &k ${PARTNER_FP}\nabout:\n  copy: *k\n`,
      "&k",
      "signing.partner_fingerprint_before_invite",
    ],
  ])(
    "the invite's clear refuses %s and leaves the file unchanged",
    (_name, text, marker, label) => {
      expectRefusedUnchanged(
        text,
        () => clearPartnerFingerprintForInvite(configFile),
        label,
        lineOf(text, marker),
      );
    },
  );

  test("the partner pin refuses an anchored kept value another key aliases", () => {
    const text = `${FILEDROP}${signing}  partner_fingerprint_before_invite: &k ${PARTNER_FP}\nabout:\n  copy: *k\n`;
    expectRefusedUnchanged(
      text,
      () => persistPartnerFingerprint(configFile, PARTNER_FP),
      "signing.partner_fingerprint_before_invite",
      lineOf(text, "&k"),
    );
  });
});

describe("the invitation relay writer", () => {
  const RELAY = { turn: ["turns:relay.example.org:443"] };
  const WEBRTC_BLOCK =
    "  channel: webrtc\n  server:\n    host: peer.example.org\n";

  const RELAY_IN_FILE =
    "  invitation_relay:\n    turn:\n      - turns:old.example.org:443\n";

  test.each<[string, typeof RELAY | undefined, string]>([
    ["set", RELAY, ""],
    ["removed", undefined, RELAY_IN_FILE],
  ])(
    "refuses a connection block written as an alias, the relay %s, with exit 64",
    (_name, relay, relayInFile) => {
      const text = `about:\n  saved: &c\n  ${(WEBRTC_BLOCK + relayInFile).trimEnd().replace(/\n/g, "\n  ")}\nconnection: *c\n${TERMS}`;
      fs.writeFileSync(configFile, text);
      expect(loaded().connection.channel).toBe("webrtc");
      let caught: unknown;
      try {
        persistInvitationRelay(configFile, relay);
      } catch (err) {
        caught = err;
      }
      expect(exitCodeForError(caught)).toBe(64);
      expect((caught as Error).message).toContain(
        "uses a YAML anchor, alias, or merge key for " +
          `connection.invitation_relay at line ${lineOf(text, "connection: *c")}, ` +
          "so alcove does not change it.",
      );
      expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    },
  );

  test.each<[string, string | undefined]>([
    ["set", "relay"],
    ["removed", undefined],
  ])(
    "leaves a connection block written as an alias on a channel that is not webrtc, the relay %s",
    (_name, relay) => {
      const text = `about:\n  saved: &c\n    channel: filedrop\n    path: /mnt/share/drop\nconnection: *c\n${TERMS}`;
      fs.writeFileSync(configFile, text);
      expect(
        persistInvitationRelay(configFile, relay ? RELAY : undefined),
      ).toBe("notWebrtc");
      expect(fs.readFileSync(configFile, "utf8")).toBe(text);
      expect(
        invitationRelayWrites(configFile, relay ? RELAY : undefined),
      ).toEqual([]);
    },
  );

  test("writes nothing, and does not refuse, where no relay is in the file or the invitation", () => {
    const text = `about:\n  saved: &c\n  ${WEBRTC_BLOCK.trimEnd().replace(/\n/g, "\n  ")}\nconnection: *c\n${TERMS}`;
    fs.writeFileSync(configFile, text);
    expect(persistInvitationRelay(configFile, undefined)).toBe("absent");
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
    expect(invitationRelayWrites(configFile, undefined)).toEqual([]);
    expect(invitationRelayWrites(configFile, RELAY)).toEqual([
      ["connection", "invitation_relay"],
    ]);
  });

  test("names the relay path to write only where the channel, read resolved, is webrtc", () => {
    fs.writeFileSync(
      configFile,
      `about:\n  ch: &ch webrtc\nconnection:\n${WEBRTC_BLOCK.replace("channel: webrtc", "channel: *ch")}${TERMS}`,
    );
    expect(invitationRelayWrites(configFile, RELAY)).toEqual([
      ["connection", "invitation_relay"],
    ]);
  });

  test("sets the relay where connection.channel is an alias, leaving it in place", () => {
    const text = `about:\n  ch: &ch webrtc\nconnection:\n${WEBRTC_BLOCK.replace("channel: webrtc", "channel: *ch")}${TERMS}`;
    fs.writeFileSync(configFile, text);
    expect(persistInvitationRelay(configFile, RELAY)).toBe("set");
    expect(loaded().connection).toMatchObject({
      channel: "webrtc",
      invitationRelay: RELAY,
    });
    const written = fs.readFileSync(configFile, "utf8");
    expect(written).toContain("  ch: &ch webrtc\n");
    expect(written).toContain("  channel: *ch\n");
  });
});

describe("a terms writer", () => {
  const terms = parseExchangeSpec(YAML.parse(FILEDROP)).linkageTerms!;
  const update = {
    linkageTerms: { ...terms, identity: "Other Party" },
    expectedPartnerDeduplicate: true,
  } as const;

  test.each<[string, string, string, string]>([
    [
      "an anchored linkage_terms block another key aliases",
      `${FILEDROP.replace("linkage_terms:", "linkage_terms: &t")}about:\n  copy: *t\n`,
      "linkage_terms",
      "&t",
    ],
    [
      "an anchored record another key aliases",
      `${FILEDROP}expected_partner_deduplicate: &d false\nabout:\n  copy: *d\n`,
      "expected_partner_deduplicate",
      "&d",
    ],
    ["an anchored document", `--- &doc\n${FILEDROP}`, "linkage_terms", "&doc"],
    [
      "an anchor inside linkage_terms another key aliases",
      `${FILEDROP.replace("identity: Test Party", "identity: &who Test Party")}about:\n  who: *who\n`,
      "linkage_terms",
      "&who",
    ],
    [
      "an anchored block inside linkage_terms a merge key outside uses",
      `%YAML 1.1\n---\n${FILEDROP.replace("  output:\n", "  output: &out\n")}about:\n  <<: *out\n`,
      "linkage_terms",
      "&out",
    ],
  ])(
    "refuses %s and leaves the file unchanged",
    (_name, text, label, marker) => {
      expectRefusedUnchanged(
        text,
        () => persistTermsUpdate(configFile, update),
        label,
        lineOf(text, marker),
      );
    },
  );

  test("writes the update over an anchor inside linkage_terms that no key outside it uses", () => {
    const text = FILEDROP.replace(
      "  linkage_fields:\n    - name: ssn\n",
      "  linkage_fields:\n    - name: &f ssn\n",
    ).replace("        - field: ssn\n", "        - field: *f\n");
    fs.writeFileSync(configFile, text);
    persistTermsUpdate(configFile, update);
    expect(loaded().linkageTerms?.identity).toBe("Other Party");
    expect(fs.readFileSync(configFile, "utf8")).not.toContain("&f");
  });

  test("writes the update into a file whose anchors are off its path", () => {
    const text = FILEDROP.replace(
      "  path: /mnt/share/drop\n",
      "  path: /mnt/share/drop\n  options:\n    peer_timeout_ms: &t 1000\n" +
        "    inactivity_timeout_ms: *t\n",
    );
    fs.writeFileSync(configFile, text);
    persistTermsUpdate(configFile, update);
    const written = fs.readFileSync(configFile, "utf8");
    expect(loaded().linkageTerms?.identity).toBe("Other Party");
    expect(loaded().expectedPartnerDeduplicate).toBe(true);
    expect(written).toContain("    peer_timeout_ms: &t 1000\n");
    expect(written).toContain("    inactivity_timeout_ms: *t\n");
  });
});

describe("the pre-connection check of a run's writes", () => {
  test("names the paths a run writes after contact", () => {
    const spec = parseExchangeSpec(YAML.parse(SFTP));
    expect(
      exchangeRunConfigWrites({
        connection: spec.connection,
        signing: { mode: "certificate", identityFile: "/x.json" },
        linkageTerms: spec.linkageTerms,
        acceptanceRecordWritten: true,
      }),
    ).toEqual([
      ["connection", "server", "host_key_fingerprint"],
      ["signing", "partner_fingerprint"],
      ["linkage_terms", "payload", "receive"],
      ["expected_partner_deduplicate"],
    ]);
    expect(
      exchangeRunConfigWrites({
        connection: {
          ...spec.connection,
          server: {
            ...(spec.connection as { server: object }).server,
            hostKeyFingerprint: "SHA256:pinned",
          },
        } as typeof spec.connection,
        signing: {
          mode: "certificate",
          identityFile: "/x.json",
          partnerFingerprint: PARTNER_FP,
        },
        linkageTerms: {
          ...spec.linkageTerms!,
          payload: { receive: [] },
        },
        acceptanceRecordWritten: false,
      }),
    ).toEqual([]);
  });

  test("names the kept pre-invite pin only where the run pins and the file keeps one", () => {
    const spec = parseExchangeSpec(YAML.parse(FILEDROP));
    const run = (
      signing: Parameters<typeof exchangeRunConfigWrites>[0]["signing"],
    ) =>
      exchangeRunConfigWrites({
        connection: spec.connection,
        signing,
        linkageTerms: { ...spec.linkageTerms!, payload: { receive: [] } },
        acceptanceRecordWritten: false,
      });
    expect(
      run({ mode: "certificate", partnerFingerprintBeforeInvite: PARTNER_FP }),
    ).toEqual([
      ["signing", "partner_fingerprint"],
      ["signing", "partner_fingerprint_before_invite"],
    ]);
    expect(run({ mode: "certificate" })).toEqual([
      ["signing", "partner_fingerprint"],
    ]);
    expect(
      run({
        mode: "certificate",
        partnerFingerprint: PARTNER_FP,
        partnerFingerprintBeforeInvite: PARTNER_FP,
      }),
    ).toEqual([]);
  });

  test("leaves out the receive list where the terms fill none", () => {
    const spec = parseExchangeSpec(YAML.parse(FILEDROP));
    const terms = spec.linkageTerms!;
    for (const linkageTerms of [
      { ...terms, algorithm: "psi-c" as const },
      { ...terms, output: { ...terms.output, expectsOutput: false } },
    ])
      expect(
        exchangeRunConfigWrites({
          connection: spec.connection,
          linkageTerms,
          acceptanceRecordWritten: false,
        }),
      ).toEqual([]);
  });

  test("refuses an anchored path with the run stopped before connecting, writing nothing", () => {
    const text = `${FILEDROP}expected_partner_deduplicate: &d false\nabout:\n  copy: *d\n`;
    fs.writeFileSync(configFile, text);
    expect(() =>
      assertRunConfigWritesUnanchored(configFile, [
        ["expected_partner_deduplicate"],
      ]),
    ).toThrow(
      "uses a YAML anchor, alias, or merge key for " +
        `expected_partner_deduplicate at line ${lineOf(text, "&d")}, so ` +
        "this run, which may write it, stopped before connecting. Remove " +
        "the anchor, alias, or merge key on that line so each value is " +
        "written out in full, then run the command again.",
    );
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  });
});
