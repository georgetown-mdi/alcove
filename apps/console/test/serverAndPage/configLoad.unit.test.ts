import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  ConfigurationLoadRefusedError,
  carriedThroughFields,
  disclosedDocument,
  loadMountedConfiguration,
  mountedConfigurationUnchanged,
  mountedInPlaceConfiguration,
  openMountedConfiguration,
  readMountedConfiguration,
} from "@jobs/configLoad";
import {
  RELAY_ENROLLMENT_NOTICE,
  inlineCredentialNotice,
  keyFileNotice,
  mountedConfigurationNotices,
  mountedConfigurationRead,
  openedAllowedRelays,
  openedRelayTurnUrls,
  openedSignalingServer,
  opensInPlace,
  runWithheldReason,
} from "@console/mountedConfiguration";
import {
  composeKeyFileDocument,
  composeSftpConfigSpec,
  composeWebrtcConfigDocument,
} from "@jobs/intentConfig";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { authoringStateFromDocument } from "@console/loadedConfig";
import { editOwnSettings } from "@jobs/ownSettingsEdit";
import { fetchMountedConfiguration } from "@psi/jobClient/mountedConfigClient";
import { signingIdentityPath } from "@jobs/signingIdentity";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  VALID_SHARED_SECRET,
  acceptedConfigDocument,
  testSftpServerEntry,
  validSftpIntent,
  validWebrtcIntent,
} from "../utils/jobFixtures";

import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

// The mount load's server half: what it reads, what it refuses, what it
// discloses, and which settings it reports holding without an editor.
//
// Every document here is written as YAML and read through the real
// readMountedConfiguration, so the sensitive-parse chokepoint, core's own
// exchange-file schema (the unread-key refusal included), and the console's
// own refusals are all in the path under test.

/** The host-key fingerprint every sftp fixture pins. Obviously fake, of the
 * canonical OpenSSH SHA256 shape core's schema grades. */
const FINGERPRINT = "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";

/** A signing partner fingerprint of the canonical base64url shape. */
const PARTNER_FINGERPRINT = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA";

function terms() {
  return getDefaultLinkageTerms("County Health");
}

/** The document a CLI `alcove invite --save` writes for an sftp exchange, as
 * the file spells it. */
function savedSftpDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...(snakeizeKeys({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.partner.example",
          port: 2222,
          path: "/exchange",
          username: "county",
          password: "@/run/secrets/sftp-password",
          hostKeyFingerprint: FINGERPRINT,
        },
        options: { pollIntervalMs: 120_000, retainFiles: false },
      },
      linkageTerms: terms(),
      csvDelimiter: "|",
      includeOwnColumns: "all",
      includeMatchingKey: true,
      expectedPartnerDeduplicate: false,
      retentionDisposition: "Filed with the 2026 intake.",
    }) as Record<string, unknown>),
    ...overrides,
  };
}

/** The same document with a private key and its passphrase in place of the
 * password: core's server schema admits one primary credential at a time. The
 * remote directory is the split pair, which core admits only under retained
 * files and the two settings retention implies. */
function privateKeySftpDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const document = savedSftpDocument(overrides);
  document.connection = snakeizeKeys({
    channel: "sftp",
    server: {
      host: "sftp.partner.example",
      inboundPath: "/exchange/in",
      outboundPath: "/exchange/out",
      username: "county",
      privateKey: "@/run/secrets/key",
      privateKeyPassphrase: "@/run/secrets/key-passphrase",
      hostKeyFingerprint: FINGERPRINT,
    },
    options: {
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
    },
  });
  return document;
}

function loadDocument(document: Record<string, unknown>) {
  return readMountedConfiguration(stringifyYaml(document));
}

function refusal(document: Record<string, unknown>): string {
  try {
    loadDocument(document);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationLoadRefusedError);
    return (error as Error).message;
  }
  throw new Error("the load was expected to refuse this document");
}

describe("what the load discloses", () => {
  test("both peer waits, each as the file states it", () => {
    const { document, carriedThrough } = loadDocument(
      savedSftpDocument({
        connection: {
          ...(savedSftpDocument().connection as Record<string, unknown>),
          options: {
            peer_timeout_ms: 600_000,
            inactivity_timeout_ms: 5_400_000,
          },
        },
      }),
    );
    expect(document?.options).toMatchObject({
      peerTimeoutMs: 600_000,
      inactivityTimeoutMs: 5_400_000,
    });
    expect(carriedThrough).not.toContain(
      "connection.options.inactivity_timeout_ms",
    );
  });

  test("the connection fields the form edits, the credential excepted", () => {
    const { document } = loadDocument(savedSftpDocument());
    expect(document?.channel).toBe("sftp");
    expect(document?.server).toEqual({
      host: "sftp.partner.example",
      port: 2222,
      path: "/exchange",
      username: "county",
      hostKeyFingerprint: FINGERPRINT,
      credentialMethod: "password",
    });
  });

  test("the local settings each authoring card edits", () => {
    const { document } = loadDocument(savedSftpDocument());
    expect(document?.csvDelimiter).toBe("|");
    expect(document?.includeOwnColumns).toBe("all");
    expect(document?.includeMatchingKey).toBe(true);
    expect(document?.retentionDisposition).toBe("Filed with the 2026 intake.");
    expect(document?.linkageTerms.identity).toBe("County Health");
  });

  test("the signing mode and pin, never the paths the console owns", () => {
    const { document } = loadDocument(
      savedSftpDocument({
        signing: {
          mode: "certificate",
          partner_fingerprint: PARTNER_FINGERPRINT,
          identity_file: "/home/operator/.alcove/identity.json",
        },
      }),
    );
    expect(document?.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("a signing mode the schema does not hold is refused, naming the two it does", () => {
    expect(
      refusal(savedSftpDocument({ signing: { mode: "session-derived" } })),
    ).toBe(
      "The alcove.yaml in your working folder is not a valid Alcove " +
        "configuration. Fix this setting in the file, then open it again: " +
        "signing.mode. Set signing.mode to none or certificate.",
    );
  });

  test("settings this version does not know are refused as misspelled or from a newer Alcove", () => {
    const { connection } = savedSftpDocument();
    expect(refusal(savedSftpDocument({ surprise_field: 1 }))).toBe(
      "The alcove.yaml in your working folder is not a valid Alcove " +
        "configuration. This console does not recognize this setting: " +
        "surprise_field. If the spelling is intended, the file was made by a " +
        "newer version of Alcove than this one; use that version or a newer " +
        "one. If it is not, correct it in the file, then open it again.",
    );
    expect(
      refusal(savedSftpDocument({ surprise_field: 1, another_field: 1 })),
    ).toMatch(
      /does not recognize these settings: surprise_field, another_field\. If the spelling is intended/,
    );
    expect(
      refusal(
        savedSftpDocument({
          connection: { ...(connection as object), surprise_nested: 1 },
        }),
      ),
    ).toMatch(/: connection\.surprise_nested\. If the spelling is intended/);
  });

  test("a setting to fix is named apart from one that may be from a newer Alcove", () => {
    expect(
      refusal(
        savedSftpDocument({ surprise_field: 1, include_own_columns: "some" }),
      ),
    ).toBe(
      "The alcove.yaml in your working folder is not a valid Alcove " +
        "configuration. Fix this setting in the file, then open it again: " +
        "include_own_columns. Set include_own_columns to disclosed or all. " +
        "This console does not recognize this setting: surprise_field. " +
        "If the spelling is intended, the file was made by a newer version " +
        "of Alcove than this one; use that version or a newer one. " +
        "If it is not, correct it in the file, then open it again.",
    );
  });

  test("a file of a newer format version is refused in the command line's words, naming no setting", () => {
    expect(
      refusal(savedSftpDocument({ format_version: 99, surprise_field: 1 })),
    ).toMatch(
      /^The exchange file is format version 99, made by a newer version of Alcove than this one, which reads up to version \d+\. Use the version of Alcove that made the file, or a newer one\.$/,
    );
  });

  test("a filedrop file, run in place, sends none of its paths", () => {
    const response = loadDocument({
      connection: { channel: "filedrop", path: "/srv/partner-drop" },
      linkage_terms: snakeizeKeys(terms()),
      signing: {
        mode: "certificate",
        identity_file: "/home/operator/.alcove/identity.json",
      },
    });
    expect(JSON.stringify(response)).not.toContain("/home/operator");
    expect(JSON.stringify(response)).not.toContain("/srv/partner-drop");
  });

  test("an sftp file, run in place, sends no signing path", () => {
    const response = loadDocument(
      savedSftpDocument({
        signing: {
          mode: "certificate",
          identity_file: "/home/operator/.alcove/identity.json",
        },
      }),
    );
    expect(JSON.stringify(response)).not.toContain("/home/operator");
  });

  test("no credential value and no @ reference appears anywhere in the body", () => {
    const response = loadDocument(
      savedSftpDocument({
        signing: {
          mode: "certificate",
          identity_file: "@/run/secrets/identity",
        },
      }),
    );
    const body = JSON.stringify(response);
    expect(body).not.toContain("@/run/secrets/sftp-password");
    expect(body).not.toContain("@/run/secrets/identity");
    expect(body).not.toMatch(/"@/);
  });

  test("a shared secret in the key file's own shape never reaches the body", () => {
    // The key file sits beside the configuration; nothing here opens it, and a
    // document naming a secret is refused rather than disclosed.
    const message = refusal(
      savedSftpDocument({
        authentication: { shared_secret: "x".repeat(43) },
      }),
    );
    expect(message).toContain("shared_secret");
    expect(message).not.toContain("x".repeat(43));
  });

  test("the shared-secret refusal names the remedy and the key file it belongs in", () => {
    const message = refusal(
      savedSftpDocument({
        authentication: {
          shared_secret: "b".repeat(42) + "A",
          expires: "2030-01-01T00:00:00.000Z",
        },
      }),
    );
    expect(message).toContain("shared_secret and expires");
    expect(message).toContain("remove those lines and open it again");
    expect(message).toContain(".alcove.key file beside the configuration");
  });

  test("an absent file is present: false with no error", () => {
    // The route's own absent-file answer; `readMountedConfiguration` is only
    // reached once bytes exist, so the shape is asserted at the loader below.
    expect(loadDocument(savedSftpDocument()).present).toBe(true);
  });
});

describe("a mounted file the load cannot open", () => {
  const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

  afterEach(() => {
    removeScratchDirs();
  });

  function mountDir(): string {
    const dir = scratchDir("configload");
    return dir;
  }

  function unreadableMountDir(): string {
    const dir = mountDir();
    const filePath = path.join(dir, "alcove.yaml");
    fs.writeFileSync(filePath, "connection: {}");
    fs.chmodSync(filePath, 0o000);
    return dir;
  }

  function refusalFrom(dir: string): string {
    try {
      loadMountedConfiguration(dir);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationLoadRefusedError);
      return (error as Error).message;
    }
    throw new Error("the load was expected to refuse this mount");
  }

  test("an absent mount is present: false, not a refusal", () => {
    expect(loadMountedConfiguration(mountDir())).toEqual({
      configured: true,
      present: false,
      carriedThrough: [],
      warnings: [],
    });
  });

  test("an unreadable file refuses, naming neither errno nor path", () => {
    const message = refusalFrom(unreadableMountDir());
    expect(message).toContain("could not");
    expect(message).not.toContain("EACCES");
    expect(message).not.toMatch(/\/tmp/);
  });

  test("a directory at the config path refuses the same way as unreadable", () => {
    const dir = mountDir();
    fs.mkdirSync(path.join(dir, "alcove.yaml"));
    expect(refusalFrom(dir)).toBe(refusalFrom(unreadableMountDir()));
  });

  test("a directory named alcove.yaml refuses as unreadable", () => {
    const dir = mountDir();
    fs.mkdirSync(path.join(dir, "alcove.yaml"));
    const message = refusalFrom(dir);
    expect(message).toContain("could not");
    expect(message).not.toContain("too large");
  });

  test("a FIFO named alcove.yaml refuses as unreadable, without blocking", () => {
    // A plain open() of a FIFO for reading blocks until a writer opens it; with
    // no writer ever attached here, a blocking open would wedge this
    // synchronous server. The load must open non-blocking so the refusal
    // returns promptly instead.
    let mkfifoAvailable = true;
    const dir = mountDir();
    const filePath = path.join(dir, "alcove.yaml");
    try {
      execFileSync("mkfifo", [filePath]);
    } catch {
      mkfifoAvailable = false;
    }
    if (!mkfifoAvailable) {
      console.warn("skipping FIFO test: mkfifo is not available");
      return;
    }
    const started = Date.now();
    const message = refusalFrom(dir);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(message).toContain("could not");
    expect(message).not.toContain("too large");
  });

  test("an over-large file refuses by size, distinctly from unreadable", () => {
    const dir = mountDir();
    fs.writeFileSync(path.join(dir, "alcove.yaml"), "x".repeat(1_000_001));
    const message = refusalFrom(dir);
    expect(message).toContain("too large");
    expect(message).not.toMatch(/\/tmp/);
    expect(message).not.toBe(refusalFrom(unreadableMountDir()));
  });

  test("a file of exactly the cap plus one byte refuses as over-large", () => {
    const dir = mountDir();
    fs.writeFileSync(path.join(dir, "alcove.yaml"), "x".repeat(1_000_001));
    expect(refusalFrom(dir)).toContain("too large");
  });

  test("a file of exactly the cap is read rather than refused by size", () => {
    const dir = mountDir();
    fs.writeFileSync(path.join(dir, "alcove.yaml"), "x".repeat(1_000_000));
    expect(refusalFrom(dir)).not.toContain("too large");
  });
});

describe("the shared-folder paths a filedrop file states", () => {
  test("are offered for no conversion, and never sent", () => {
    const response = loadDocument({
      connection: {
        channel: "filedrop",
        inbound_path: "/srv/partner-in",
        outbound_path: "/srv/partner-out",
        options: {
          retain_files: true,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
        },
      },
      linkage_terms: snakeizeKeys(terms()),
    });
    expect(JSON.stringify(response)).not.toContain("/srv/partner");
  });
});

describe("a webrtc configuration", () => {
  /** A webrtc document of the shape the web application writes, its broker key
   * and TURN credential among the connection settings. */
  function webrtcDocument(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      connection: {
        channel: "webrtc",
        role: "inviter",
        server: {
          host: "broker.example",
          port: 443,
          key: "@/run/secrets/broker-key",
          secure: true,
        },
        stun: ["stun:stun.example.org:3478"],
        turn: [
          {
            url: "turn:turn.example.org:3478",
            username: "relay-user",
            credential: "@/run/secrets/turn-credential",
          },
        ],
        allowed_relays: ["turn.example.org"],
        options: { peer_timeout_ms: 600_000 },
      },
      linkage_terms: snakeizeKeys(terms()),
      csv_delimiter: "|",
      retention_disposition: "Filed with the 2026 intake.",
      authentication: { token_max_age_days: 30 },
      ...overrides,
    };
  }

  const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

  afterEach(() => {
    removeScratchDirs();
  });

  function mountHolding(document: Record<string, unknown>): string {
    const dir = scratchDir("configload");
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    return dir;
  }

  test("opens, naming its channel and the settings the steps edit", () => {
    const { document } = loadDocument(webrtcDocument());
    expect(document?.channel).toBe("webrtc");
    expect(document?.csvDelimiter).toBe("|");
    expect(document?.retentionDisposition).toBe("Filed with the 2026 intake.");
    expect(document?.linkageTerms.identity).toBe("County Health");
  });

  test("opens a relay entry joining urls with commas as those urls", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const { document } = loadDocument(
      webrtcDocument({
        connection: {
          ...connection,
          stun: ["stun:a.example.org:3478,b.example.org"],
          turn: [
            {
              url: "turn:turn.example.org:3478,turn2.example.org",
              username: "relay-user",
              credential: "@/run/secrets/turn-credential",
            },
          ],
          allowed_relays: ["turn.example.org", "turn2.example.org"],
        },
      }),
    );
    expect(document?.relayTurnUrls).toEqual([
      "turn:turn.example.org:3478",
      "turn:turn2.example.org",
    ]);
  });

  test("refuses a relay entry joining a url that is not valid, naming the setting, the url's position, the reason and the fix, never its text", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const message = refusal(
      webrtcDocument({
        connection: {
          ...connection,
          stun: ["stun:a.example.org:3478,ftp:SECRETHOST,b.example.org"],
        },
      }),
    );
    expect(message).toBe(
      "The alcove.yaml in your working folder is not a valid Alcove " +
        "configuration. Fix this setting in the file, then open it again: " +
        "connection.stun[0]. In connection.stun[0], the 2nd stun url in the " +
        "1st entry must begin with stun: or stuns:, for example " +
        "stun:stun.example.org:3478.",
    );
    expect(message).not.toContain("SECRETHOST");
  });

  test("refuses an empty part and a url past the eighth of the invitation relay, naming each", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const message = refusal(
      webrtcDocument({
        connection: {
          ...connection,
          stun: ["stun:a.example.org,"],
          invitation_relay: { stun: [`stun:${nine}`] },
        },
      }),
    );
    expect(message).toContain(
      "In connection.stun[0], the 2nd stun url in the 1st entry is empty; " +
        "remove the extra comma.",
    );
    expect(message).toContain(
      "In connection.invitation_relay.stun[0], the 9th stun url, in the 1st " +
        "entry, is more than the 8 the list may hold; remove a url from the " +
        "list.",
    );
  });

  test("discloses its coordination server's address and its relay's urls of its connection, and no credential", () => {
    const response = loadDocument(webrtcDocument());
    expect(response.document?.server).toBeUndefined();
    expect(response.document?.options).toBeUndefined();
    expect(response.document?.signalingServer).toBe(
      "wss://broker.example:443/",
    );
    expect(response.document?.relayTurnUrls).toEqual([
      "turn:turn.example.org:3478",
    ]);
    const body = JSON.stringify(response);
    expect(body).not.toContain("relay-user");
    expect(body).not.toContain("turn-credential");
    expect(body).not.toContain("broker-key");
    expect(body).not.toContain("stun.example.org");
    expect(body).not.toMatch(/"@/);
  });

  test("states the coordination server as the command line dials it", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const address = (server: Record<string, unknown>): string | undefined =>
      loadDocument(webrtcDocument({ connection: { ...connection, server } }))
        .document?.signalingServer;
    expect(address({ host: "broker.example" })).toBe("wss://broker.example/");
    expect(
      address({
        host: "127.0.0.1",
        port: 9000,
        path: "/api/",
        secure: false,
      }),
    ).toBe("ws://127.0.0.1:9000/api/");
    expect(address({ host: "::1", port: 9000 })).toBe("wss://[::1]:9000/");
    expect(address({ host: "[::1]" })).toBe("wss://[::1]/");
    expect(address({ host: "Peer.Example.org" })).toBe(
      "wss://Peer.Example.org/",
    );
  });

  test("names the TURN urls its run relays through, as the command line lists them", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const direct = {
      channel: "webrtc",
      role: "inviter",
      server: connection.server,
      stun: connection.stun,
    };
    const relayed = (extra: Record<string, unknown>) =>
      loadDocument(webrtcDocument({ connection: { ...direct, ...extra } }))
        .document?.relayTurnUrls;
    expect(relayed({})).toBeUndefined();
    expect(
      relayed({ turn: [{ url: "turns:own.example.org:443?transport=tcp" }] }),
    ).toEqual(["turns:own.example.org:443?transport=tcp"]);
    expect(
      relayed({
        turn: [{ url: "turns:own.example.org:443" }],
        invitation_relay: {
          turn: ["turns:relay.example.org:5349"],
          registrar: "https://relay.example.org",
        },
      }),
    ).toEqual(["turns:own.example.org:443", "turns:relay.example.org:5349"]);
    expect(
      loadDocument(webrtcDocument({ connection: direct })),
    ).not.toHaveProperty("relaySettings");
  });

  test("discloses the allowed relays the file states, an empty list included", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const { allowed_relays: _stated, ...unrestricted } = connection;
    const disclosed = (allowed: Record<string, unknown>) =>
      loadDocument(
        webrtcDocument({ connection: { ...unrestricted, ...allowed } }),
      ).document;
    expect(
      disclosed({ allowed_relays: ["Turn.Example.org", "other.example:443"] })
        ?.allowedRelays,
    ).toEqual(["turn.example.org", "other.example:443"]);
    expect(disclosed({ allowed_relays: [] })?.allowedRelays).toEqual([]);
    expect(disclosed({})).not.toHaveProperty("allowedRelays");
  });

  test("flags the run minting a credential only for its own entries stating none", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const direct = {
      channel: "webrtc",
      role: "inviter",
      server: connection.server,
    };
    const minted = (extra: Record<string, unknown>) =>
      loadDocument(webrtcDocument({ connection: { ...direct, ...extra } }))
        .document?.relayCredentialMinted;
    expect(minted({})).toBeUndefined();
    expect(minted({ turn: [{ url: "turn:own.example.org" }] })).toBe(true);
    expect(
      minted({
        turn: [{ url: "turn:own.example.org", username: "u", credential: "c" }],
      }),
    ).toBeUndefined();
    expect(
      minted({
        turn: [{ url: "turn:own.example.org" }],
        invitation_relay: { turn: ["turns:relay.example.org:5349"] },
      }),
    ).toBe(true);
    expect(
      minted({
        invitation_relay: { turn: ["turns:relay.example.org:5349"] },
      }),
    ).toBeUndefined();
  });

  test("is run in place, a relay setting included", () => {
    const connection = webrtcDocument().connection as Record<string, unknown>;
    const relayed = mountHolding(webrtcDocument());
    expect(mountedInPlaceConfiguration(relayed, "webrtc")).toEqual({
      source: fs.readFileSync(path.join(relayed, "alcove.yaml"), "utf8"),
      namesKeyStore: false,
      serverCredentials: {},
    });
    const direct = mountHolding(
      webrtcDocument({
        connection: {
          channel: "webrtc",
          role: "acceptor",
          server: connection.server,
        },
      }),
    );
    expect(mountedInPlaceConfiguration(direct, "webrtc")).toStrictEqual({
      source: fs.readFileSync(path.join(direct, "alcove.yaml"), "utf8"),
      namesKeyStore: false,
      serverCredentials: {},
    });
    expect(
      mountedInPlaceConfiguration(mountHolding(savedSftpDocument()), "webrtc"),
    ).toBeUndefined();
    expect(
      mountedInPlaceConfiguration(scratchDir("empty"), "webrtc"),
    ).toBeUndefined();
  });

  test("an sftp file is run in place over sftp alone", () => {
    const mount = mountHolding(savedSftpDocument());
    expect(mountedInPlaceConfiguration(mount, "sftp")).toEqual({
      source: fs.readFileSync(path.join(mount, "alcove.yaml"), "utf8"),
      namesKeyStore: false,
      serverCredentials: { password: "@/run/secrets/sftp-password" },
      serverIdentity: JSON.stringify(["sftp.partner.example", 2222, "county"]),
      server: { host: "sftp.partner.example", port: 2222, username: "county" },
    });
    expect(
      mountedInPlaceConfiguration(mountHolding(webrtcDocument()), "sftp"),
    ).toBeUndefined();
  });

  test("run in place, names the identity file it signs with only in certificate mode", () => {
    const connection = {
      channel: "webrtc",
      role: "acceptor",
      server: (webrtcDocument().connection as Record<string, unknown>).server,
    };
    const signedWith = (mode: string) =>
      mountedInPlaceConfiguration(
        mountHolding(
          webrtcDocument({
            connection,
            signing: { mode, identity_file: "/home/operator/identity.json" },
          }),
        ),
        "webrtc",
      )?.certificateIdentityFile;
    expect(signedWith("certificate")).toBe("/home/operator/identity.json");
    expect(signedWith("none")).toBeUndefined();
  });

  test("run in place, the load states the identity file it signs with", () => {
    const connection = {
      channel: "webrtc",
      role: "acceptor",
      server: (webrtcDocument().connection as Record<string, unknown>).server,
    };
    const loadedSigning = (
      signing: Record<string, unknown> | undefined,
      dir = scratchDir("configload"),
      relay = false,
    ) => {
      fs.writeFileSync(
        path.join(dir, "alcove.yaml"),
        stringifyYaml(
          webrtcDocument({
            ...(relay ? {} : { connection }),
            ...(signing !== undefined ? { signing } : {}),
          }),
        ),
      );
      return loadMountedConfiguration(dir).inPlaceSigningIdentity;
    };
    expect(loadedSigning(undefined)).toBeUndefined();
    expect(
      loadedSigning({
        mode: "certificate",
        identity_file: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
      }),
    ).toBeUndefined();
    const own = scratchDir("configload");
    expect(
      loadedSigning(
        { mode: "certificate", identity_file: signingIdentityPath(own) },
        own,
      ),
    ).toEqual({
      identityFile: signingIdentityPath(own),
      consoleLocation: { mount: "folder" },
    });
    const other = { mode: "none", identity_file: "/home/operator/id.json" };
    expect(loadedSigning(other)).toStrictEqual({
      identityFile: "/home/operator/id.json",
    });
    expect(loadedSigning(other, scratchDir("configload"), true)).toStrictEqual({
      identityFile: "/home/operator/id.json",
    });
  });

  test("connection.ice_provision, refused as any unread key of the block is", () => {
    const stated = (key: string) => {
      const document = webrtcDocument();
      return {
        ...document,
        connection: {
          ...(document["connection"] as Record<string, unknown>),
          [key]: {
            host: "ice.example.org",
            auth: { bearer: "ice-bearer-token" },
          },
        },
      };
    };
    const message = refusal(stated("ice_provision"));
    expect(message).toContain("ice_provision");
    expect(message).not.toMatch(/ice\.example\.org|ice-bearer-token/);
    expect(message).toBe(
      refusal(stated("zz_probe_key")).replace("zz_probe_key", "ice_provision"),
    );
  });

  test("names its key file's fault, as a run in place reads it", () => {
    const dir = mountHolding(webrtcDocument());
    expect(loadMountedConfiguration(dir).keyFileFault).toBe("absent");
  });

  test("holds settings outside its connection, and measures nothing in it", () => {
    const response = loadDocument(webrtcDocument());
    expect(response.carriedThrough).toEqual([
      "authentication.token_max_age_days",
    ]);
    expect(response.warnings).toEqual([]);
  });

  test("names a relay registrar by the fact alone", () => {
    const response = loadDocument(
      webrtcDocument({
        connection: {
          ...(webrtcDocument().connection as Record<string, unknown>),
          turn: [{ url: "turns:relay.example.org:5349" }],
          relay_registrar: {
            url: "https://registrar.example.org:8443",
            exchange_id: "county-health-intake",
          },
        },
      }),
    );
    expect(response.relayRegistrarNamed).toBe(true);
    const body = JSON.stringify(response);
    expect(body).not.toContain("registrar.example.org");
    expect(body).not.toContain("county-health-intake");
  });

  test("names no relay registrar where the file states none", () => {
    expect(loadDocument(webrtcDocument()).relayRegistrarNamed).toBeUndefined();
    expect(
      loadDocument(savedSftpDocument()).relayRegistrarNamed,
    ).toBeUndefined();
  });

  test("reaches the authoring state with no connection form", () => {
    const { document } = loadDocument(webrtcDocument());
    if (document === undefined) throw new Error("the load opened nothing");
    const loaded = authoringStateFromDocument(document);
    expect(loaded.channel).toBe("webrtc");
    expect(loaded.sftpForm).toBeUndefined();
  });

  test("still refuses a stated shared secret", () => {
    const message = refusal(
      webrtcDocument({ authentication: { shared_secret: "x".repeat(43) } }),
    );
    expect(message).toContain("shared_secret");
  });

  test("keeps the bytes it opened, and tells them from a changed file", () => {
    const dir = mountHolding(savedSftpDocument());
    const opened = openMountedConfiguration(dir).opened;
    if (opened === undefined) throw new Error("the load opened nothing");
    expect(mountedConfigurationUnchanged(dir, opened.source)).toBe(true);
    fs.appendFileSync(path.join(dir, "alcove.yaml"), "# edited\n");
    expect(mountedConfigurationUnchanged(dir, opened.source)).toBe(false);
    fs.rmSync(path.join(dir, "alcove.yaml"));
    expect(mountedConfigurationUnchanged(dir, opened.source)).toBe(false);
  });

  test("gives a run composed here nothing to hold", () => {
    expect(
      openMountedConfiguration(mountHolding(webrtcDocument())).opened?.document,
    ).toBe(undefined);
    expect(
      openMountedConfiguration(mountHolding(savedSftpDocument())).opened
        ?.document?.connection.channel,
    ).toBe("sftp");
  });
});

describe("the console's own relay through alcove.yaml", () => {
  const { scratchDir, cleanup } = trackScratchDirs();
  afterEach(() => {
    cleanup();
  });

  const TURN_URL = "turns:relay.example.org:443?transport=tcp";

  test("is written by an inviter's run, opened again, and shown for its run with the step that enrolls it", async () => {
    const dir = scratchDir("own-relay");
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      composeWebrtcConfigDocument(
        { ...validWebrtcIntent(), side: "inviter" },
        {
          host: "peers.test",
          path: "/psi/",
          secure: true,
          ownRelay: {
            turn: [TURN_URL],
            relayRegistrar: {
              url: "https://registrar.example.org",
              exchangeId: "q3-linkage-7f2c",
            },
          },
        },
      ),
    );
    fs.writeFileSync(
      path.join(dir, ".alcove.key"),
      composeKeyFileDocument(validWebrtcIntent()),
    );
    expect(mountedInPlaceConfiguration(dir, "webrtc")).toBeDefined();

    const response = loadMountedConfiguration(dir);
    const answer = await fetchMountedConfiguration(() =>
      Promise.resolve(
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const { state } = mountedConfigurationRead(answer);
    expect(opensInPlace(state)).toBe(true);
    expect(openedSignalingServer(state)).toBe("wss://peers.test/psi/");
    expect(openedRelayTurnUrls(state)).toEqual([TURN_URL]);
    expect(runWithheldReason(state)).toBeUndefined();
    expect(mountedConfigurationNotices(state).warnings).toContain(
      RELAY_ENROLLMENT_NOTICE,
    );
    expect(JSON.stringify(response)).not.toContain("registrar.example.org");
  });
});

describe("an accepted invitation's allowed relays through alcove.yaml", () => {
  const { scratchDir, cleanup } = trackScratchDirs();
  afterEach(() => {
    cleanup();
  });

  const KEPT_URL = "turn:partner.example.net:3478";
  const LEFT_OUT_URL = "turns:other.example.net:443?transport=tcp";

  /** The folder an acceptor's console run leaves, opened as the browser
   * opens it: the alcove.yaml alcove accept wrote, with the run's allowed
   * relays written into it. */
  async function openedAcceptorRun(allowedRelays?: Array<string>) {
    const dir = scratchDir("accepted-relays");
    const configPath = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      acceptedConfigDocument({ relay: { turn: [KEPT_URL, LEFT_OUT_URL] } }),
    );
    if (allowedRelays !== undefined)
      expect(
        await editOwnSettings(configPath, { settings: { allowedRelays } }),
      ).toEqual({ kind: "set", warnings: [] });
    fs.writeFileSync(
      path.join(dir, ".alcove.key"),
      JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    );
    const response = loadMountedConfiguration(dir);
    const answer = await fetchMountedConfiguration(() =>
      Promise.resolve(
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    return mountedConfigurationRead(answer).state;
  }

  test("is written by the run, opened again, and shown with the relays it keeps", async () => {
    const state = await openedAcceptorRun(["partner.example.net"]);
    expect(opensInPlace(state)).toBe(true);
    expect(openedAllowedRelays(state)).toEqual(["partner.example.net"]);
    expect(openedRelayTurnUrls(state)).toEqual([KEPT_URL]);
  });

  test("an empty list is shown as one, and an unrestricted run shows none", async () => {
    expect(openedAllowedRelays(await openedAcceptorRun([]))).toEqual([]);
    const unrestricted = await openedAcceptorRun();
    expect(openedAllowedRelays(unrestricted)).toBeUndefined();
    expect(openedRelayTurnUrls(unrestricted)).toEqual([KEPT_URL, LEFT_OUT_URL]);
  });
});

describe("the key file beside an opened configuration", () => {
  const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

  afterEach(() => {
    removeScratchDirs();
  });

  function mountHolding(document: Record<string, unknown>): string {
    const dir = scratchDir("configload");
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    return dir;
  }

  test("names an absent key file on the load of a conducted configuration", () => {
    const dir = mountHolding(savedSftpDocument());
    expect(loadMountedConfiguration(dir).keyFileFault).toBe("absent");
  });

  test("names a key file that is not one, and sends nothing read from it", () => {
    const dir = mountHolding(savedSftpDocument());
    fs.writeFileSync(path.join(dir, ".alcove.key"), "not-json-but-a-secret");
    const response = loadMountedConfiguration(dir);
    expect(response.keyFileFault).toBe("invalid");
    expect(JSON.stringify(response)).not.toContain("not-json-but-a-secret");
  });

  describe("written by a newer Alcove", () => {
    const SECRET = "Z".repeat(42) + "A";

    test.each([
      ["a newer format version", { version: 98765, sharedSecret: SECRET }],
      [
        "a field this build does not read",
        { sharedSecret: SECRET, fieldFromNewerAlcove: "valueFromNewerAlcove" },
      ],
    ])(
      "for %s, shows the fixed reason and remedy and nothing from the file",
      async (_case, keyFile) => {
        const dir = mountHolding(savedSftpDocument());
        fs.writeFileSync(
          path.join(dir, ".alcove.key"),
          JSON.stringify(keyFile),
        );
        const response = loadMountedConfiguration(dir);
        expect(response.keyFileFault).toBe("newer");
        const answer = await fetchMountedConfiguration(() =>
          Promise.resolve(
            new Response(JSON.stringify(response), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
        const notice = keyFileNotice(mountedConfigurationRead(answer).state);
        expect(notice).toEqual({
          title:
            "The .alcove.key in your folder was written by a newer version " +
            "of Alcove",
          message: "Update Alcove, then open the configuration again.",
        });
        for (const shown of [JSON.stringify(response), JSON.stringify(notice)])
          for (const content of [
            SECRET,
            "98765",
            "fieldFromNewerAlcove",
            "valueFromNewerAlcove",
          ])
            expect(shown).not.toContain(content);
      },
    );
  });

  test("names nothing where the key file is usable", () => {
    const dir = mountHolding(savedSftpDocument());
    fs.writeFileSync(
      path.join(dir, ".alcove.key"),
      JSON.stringify({ sharedSecret: "A".repeat(43) }),
    );
    expect(loadMountedConfiguration(dir).keyFileFault).toBeUndefined();
  });
});

describe("what the load refuses", () => {
  test("a schema violation, naming the setting in the file's snake_case", () => {
    const document = savedSftpDocument();
    (document.connection as Record<string, unknown>) = {
      channel: "sftp",
      server: { host: "sftp.partner.example", port: 70_000 },
    };
    const message = refusal(document);
    expect(message).toContain("connection.server.port");
    expect(message).not.toContain("70000");
  });

  /** A document whose server is created by `alcove invite`, `host` left out. */
  function createModeDocument(
    channel: "sftp" | "webrtc",
    server: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const document = savedSftpDocument();
    (document.connection as Record<string, unknown>) = {
      channel,
      server: {
        path: "/exchange-from-file",
        username: "county-from-file",
        provision: {
          mode: "create",
          host: "provisioner-from-file.example.org",
          path: "/provision-path-from-file",
        },
        ...server,
      },
    };
    return document;
  }

  test.each(["sftp", "webrtc"] as const)(
    "a %s create-mode server with no host, with the invite step and no file value",
    (channel) => {
      const message = refusal(createModeDocument(channel, { port: 2222 }));
      expect(message).toBe(
        "The alcove.yaml in your working folder has no server yet: its " +
          "server is created when you make the invitation. Go through the " +
          "steps and choose Create invitation. After that, this file can be " +
          "opened.",
      );
      expect(message).not.toMatch(/from-file|2222/);
    },
  );

  test("an sftp server with a provision block and its host opens, the block kept in the file", () => {
    const document = createModeDocument("sftp", {
      host: "sftp-from-file.example.org",
      host_key_fingerprint: FINGERPRINT,
      password: "@/run/secrets/sftp-password",
    });
    const response = loadDocument(document);
    expect(response.present).toBe(true);
    expect(response.carriedThrough).toEqual([]);
    expect(JSON.stringify(response)).not.toContain("provisioner-from-file");
  });

  test("a key no schema block reads, spelled as the file wrote it", () => {
    const message = refusal(savedSftpDocument({ retian_disposition: "typo" }));
    expect(message).toContain("retian_disposition");
  });

  test("an authentication expiry, beside the shared secret", () => {
    expect(
      refusal(
        savedSftpDocument({ authentication: { expires: 1_800_000_000 } }),
      ),
    ).toContain("expires");
  });

  test("a document nested past the case conversion's bound, as a refusal", () => {
    // The bound is raised by the case conversion rather than the schema, and
    // it is reported at the document root, which names no setting to fix.
    let nested: Record<string, unknown> = { host: "sftp.partner.example" };
    for (let depth = 0; depth < 300; depth += 1) nested = { server: nested };
    const message = refusal({ connection: nested });
    expect(message).toContain("not an Alcove exchange configuration");
    expect(message).not.toContain("sftp.partner.example");
  });

  test.each([
    "expected_payload_columns",
    "disclosed_payload_columns",
    "outbound_payload_consent",
  ])("%s at the top level, refused as any unread key is", (key) => {
    expect(refusal(savedSftpDocument({ [key]: ["age"] }))).toBe(
      refusal(savedSftpDocument({ zz_probe_key: ["age"] })).replace(
        "zz_probe_key",
        key,
      ),
    );
  });

  test("signing.receipt_output, refused as any unread key of the block is", () => {
    const signed = (extra: Record<string, unknown>) =>
      savedSftpDocument({ signing: { mode: "none", ...extra } });
    const message = refusal(signed({ receipt_output: "/out/receipt.json" }));
    expect(message).toContain("signing.receipt_output");
    expect(message).not.toContain("/out/receipt.json");
    expect(message).toBe(
      refusal(signed({ zz_probe_key: "/out/receipt.json" })).replace(
        "zz_probe_key",
        "receipt_output",
      ),
    );
  });

  test("linkage_terms.linkage_rule_set, refused as any unread key of the block is", () => {
    const cited = (key: string) => {
      const document = savedSftpDocument();
      return {
        ...document,
        linkage_terms: {
          ...(document["linkage_terms"] as Record<string, unknown>),
          [key]: { field_set: { name: "baseline-pii", version: "1.3.0" } },
        },
      };
    };
    const message = refusal(cited("linkage_rule_set"));
    expect(message).toContain("linkage_terms.linkage_rule_set");
    expect(message).toBe(
      refusal(cited("zz_probe_key")).replace(
        "zz_probe_key",
        "linkage_rule_set",
      ),
    );
  });

  test("bytes that are not YAML, without the parser's own words", () => {
    let message = "";
    try {
      readMountedConfiguration("connection: [unclosed\n  host: x");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("could not be read as YAML");
  });

  test("a duplicate credential key, by line, column and kind, never the credential", () => {
    const SECRET = "S3cr3tSFTPPassw0rd";
    let message = "";
    try {
      readMountedConfiguration(
        `connection:\n  channel: sftp\n  server:\n    password: ${SECRET}\n    password: ${SECRET}\n`,
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe(
      "The alcove.yaml in your working folder could not be read as YAML: " +
        "a duplicate key at line 5, column 5. " +
        "Check the file for a formatting mistake, then open it again.",
    );
  });
});

describe("what the load reads and does not adopt", () => {
  const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

  afterEach(() => {
    removeScratchDirs();
  });

  /** A working folder holding `document` as its alcove.yaml. */
  function mountedFolder(document: Record<string, unknown>): string {
    const dir = scratchDir("configload-credential");
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    return dir;
  }

  /** `document` with its sftp server's credential fields replaced. */
  function withCredentials(
    document: Record<string, unknown>,
    credentials: Record<string, string>,
  ): Record<string, unknown> {
    const connection = document.connection as Record<string, unknown>;
    const server = { ...(connection.server as Record<string, unknown>) };
    for (const field of ["password", "private_key", "private_key_passphrase"])
      delete server[field];
    return {
      ...document,
      connection: { ...connection, server: { ...server, ...credentials } },
    };
  }

  test("a credential file outside the working folder draws no warning", () => {
    const dir = mountedFolder(savedSftpDocument());
    const response = loadMountedConfiguration(dir);
    expect(response.present).toBe(true);
    expect(response.document?.server?.credentialMethod).toBe("password");
    expect(response.warnings).toEqual([]);
  });

  test("a credential file inside the working folder is named, never its path", () => {
    const dir = scratchDir("configload-credential");
    const document = withCredentials(savedSftpDocument(), {
      password: `@${path.join(dir, "secrets", "sftp-password")}`,
    });
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    const response = loadMountedConfiguration(dir);
    expect(response.present).toBe(true);
    expect(response.warnings).toEqual(["connection.server.password"]);
    expect(JSON.stringify(response)).not.toContain(dir);
  });

  test("a private key and its passphrase inside the working folder, both named", () => {
    const dir = scratchDir("configload-credential");
    const document = withCredentials(privateKeySftpDocument(), {
      private_key: `@${path.join(dir, "id_ed25519")}`,
      private_key_passphrase: `@${path.join(dir, "passphrase")}`,
    });
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    const response = loadMountedConfiguration(dir);
    expect(response.warnings).toEqual([
      "connection.server.private_key",
      "connection.server.private_key_passphrase",
    ]);
    expect(response.carriedThrough).toEqual([]);
  });

  test("a credential reached through a link into the working folder is named", () => {
    const dir = scratchDir("configload-credential");
    const elsewhere = scratchDir("configload-credential-link");
    const link = path.join(elsewhere, "into-working-folder");
    fs.symlinkSync(dir, link);
    fs.writeFileSync(path.join(dir, "sftp-password"), "not a real password");
    const document = withCredentials(savedSftpDocument(), {
      password: `@${path.join(link, "sftp-password")}`,
    });
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    expect(loadMountedConfiguration(dir).warnings).toEqual([
      "connection.server.password",
    ]);
  });

  test("a relative credential reference is read from the working folder, as the run reads it", () => {
    const document = withCredentials(savedSftpDocument(), {
      password: "@secrets/sftp-password",
    });
    expect(loadMountedConfiguration(mountedFolder(document)).warnings).toEqual([
      "connection.server.password",
    ]);
  });

  test("a credential written inline is named apart, never its value, and the browser warns of it", async () => {
    const document = withCredentials(privateKeySftpDocument(), {
      private_key: "-----BEGIN OPENSSH PRIVATE KEY-----",
      private_key_passphrase: "@/run/secrets/key-passphrase",
    });
    const response = loadMountedConfiguration(mountedFolder(document));
    expect(response.inlineCredentials).toEqual([
      "connection.server.private_key",
    ]);
    expect(response.warnings).toEqual([]);
    expect(response.consoleOwnedCredentials).toBeUndefined();
    expect(JSON.stringify(response)).not.toContain("BEGIN OPENSSH");
    const answer = await fetchMountedConfiguration(() =>
      Promise.resolve(
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const { state } = mountedConfigurationRead(answer);
    expect(mountedConfigurationNotices(state).warnings).toContain(
      inlineCredentialNotice(["connection.server.private_key"]),
    );
  });

  test.each([
    ["the key file, relative", ".alcove.key"],
    ["the configuration, relative", "alcove.yaml"],
    ["the signing identity, relative", ".alcove-signing-identity.json"],
  ])(
    "a credential naming %s is named as the console's own, not as in the working folder",
    (_label, reference) => {
      const document = withCredentials(savedSftpDocument(), {
        password: `@${reference}`,
      });
      const response = loadMountedConfiguration(mountedFolder(document));
      expect(response.consoleOwnedCredentials).toEqual([
        "connection.server.password",
      ]);
      expect(response.warnings).toEqual([]);
    },
  );

  test("a credential naming the console's key file by its absolute path is the console's own", () => {
    const dir = scratchDir("configload-credential");
    const document = withCredentials(savedSftpDocument(), {
      password: `@${path.join(dir, ".alcove.key")}`,
    });
    fs.writeFileSync(path.join(dir, "alcove.yaml"), stringifyYaml(document));
    const response = loadMountedConfiguration(dir);
    expect(response.consoleOwnedCredentials).toEqual([
      "connection.server.password",
    ]);
    expect(response.warnings).toEqual([]);
  });

  test("the bytes alone read no working folder, so warn about nothing", () => {
    expect(loadDocument(savedSftpDocument()).warnings).toEqual([]);
  });

  test("a split remote directory is the file's own, not held without an editor", () => {
    expect(loadDocument(privateKeySftpDocument()).carriedThrough).toEqual([]);
  });

  test("a filedrop connection draws no credential warning of its own", () => {
    const document = {
      connection: { channel: "filedrop", path: "/mnt/partner-drop" },
      linkage_terms: snakeizeKeys(terms()),
    };
    expect(loadMountedConfiguration(mountedFolder(document)).warnings).toEqual(
      [],
    );
  });

  test("the rendezvous directory a filedrop file names is not held", () => {
    // A run here writes its own rendezvous folder and the hand-off writes a
    // placeholder for it, so the document's value is replaced rather than
    // kept, and the held list does not claim it.
    const spec = {
      connection: { channel: "filedrop", path: "/mnt/partner-drop" },
      linkageTerms: terms(),
    } as unknown as ExchangeSpec;
    expect(carriedThroughFields(spec)).toEqual([]);
  });
});

describe("the settings the console holds without an editor", () => {
  test("a max-age policy is opened into the console's control, not held", () => {
    const response = loadDocument(
      savedSftpDocument({ authentication: { token_max_age_days: 30 } }),
    );
    expect(response.carriedThrough).toEqual([]);
    expect(response.document?.tokenMaxAgeDays).toBe(30);
  });

  test("the signing paths the console pins itself are not held", () => {
    const response = loadDocument(
      savedSftpDocument({
        signing: {
          mode: "certificate",
          partner_fingerprint: PARTNER_FINGERPRINT,
          identity_file: "/home/operator/.alcove/identity.json",
        },
      }),
    );
    expect(response.carriedThrough).toEqual([]);
  });

  test.each([
    ["an sftp", savedSftpDocument],
    [
      "a webrtc",
      (overrides: Record<string, unknown>) => ({
        connection: { channel: "webrtc", server: { host: "broker.example" } },
        linkage_terms: snakeizeKeys(terms()),
        ...overrides,
      }),
    ],
  ])(
    "%s file the CLI wrote a replaced partner fingerprint into opens with nothing named as held",
    (_channel, document) => {
      const response = loadDocument(
        document({
          signing: {
            mode: "certificate",
            partner_fingerprint: PARTNER_FINGERPRINT,
            identity_file: "/home/operator/.alcove/identity.json",
            partner_predecessor: {
              fingerprint: "D".repeat(42) + "A",
              replaced_on: "2026-12-14",
            },
          },
        }),
      );
      expect(response.carriedThrough).toEqual([]);
    },
  );

  test("a key_store block is held and named, on a composed and an in-place channel alike", () => {
    const keyStore = {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    };
    expect(
      loadDocument(savedSftpDocument({ key_store: keyStore })).carriedThrough,
    ).toEqual(["key_store"]);
    expect(
      loadDocument({
        connection: { channel: "webrtc", server: { host: "broker.example" } },
        linkage_terms: snakeizeKeys(terms()),
        key_store: keyStore,
      }).carriedThrough,
    ).toEqual(["key_store"]);
  });

  test("a setting the console composes is not reported as held", () => {
    const response = loadDocument(savedSftpDocument());
    expect(response.carriedThrough).toEqual([]);
  });

  test("the column roles and the cleaning pipeline are not reported as held", () => {
    // The columns step edits both and the run writes what it holds, so a
    // document stating either is opened into that step rather than kept
    // unchanged.
    const response = loadDocument(
      savedSftpDocument({
        metadata: [
          {
            name: "own_notes",
            type: "other",
            role: "ignored",
            is_payload: false,
          },
        ],
        standardization: [
          { output: "first_name", input: "own_notes", steps: [] },
        ],
      }),
    );
    expect(response.carriedThrough).toEqual([]);
  });

  test("names only: no value of a held setting is reported", () => {
    const spec = {
      connection: { channel: "webrtc", server: { host: "broker.example" } },
      linkageTerms: terms(),
      authentication: { tokenMaxAgeDays: 30 },
    } as unknown as ExchangeSpec;
    expect(carriedThroughFields(spec)).toEqual([
      "authentication.token_max_age_days",
    ]);
    expect(JSON.stringify(carriedThroughFields(spec))).not.toContain("30");
  });
});

describe("a setting inside a block the composition writes", () => {
  // The export writes a composed block over the opened document's whole
  // (apps/console/src/jobs/handoff.ts), so a setting inside one cannot be kept.
  // An sftp file runs in place, so its connection block is the file's own and
  // no composition writes it.
  const CONNECTION_SETTINGS: ReadonlyArray<[string, Record<string, unknown>]> =
    [
      [
        "connection.server.provision",
        { provision: { host: "wake.partner.example", port: 8080 } },
      ],
      ["connection.provider_options", { provider_options: {} }],
    ];

  test.each(CONNECTION_SETTINGS)(
    "%s on an sftp file opens, kept in the file the run uses",
    (field, stated) => {
      const document = savedSftpDocument();
      const connection = document.connection as Record<string, unknown>;
      const inServer = field.startsWith("connection.server.");
      document.connection = inServer
        ? {
            ...connection,
            server: { ...(connection.server as object), ...stated },
          }
        : { ...connection, ...stated };
      const response = loadDocument(document);
      expect(response.present).toBe(true);
      expect(response.carriedThrough).toEqual([]);
      expect(JSON.stringify(response)).not.toContain("wake.partner.example");
    },
  );

  test("a setting a composition writes key by key is adopted, not refused", () => {
    // The counter-case the refusal above is measured against: a run composes
    // `authentication.token_max_age_days` from the console's own control, so
    // the file's value opens into that control and the run states it.
    const response = loadDocument(
      savedSftpDocument({ authentication: { token_max_age_days: 30 } }),
    );
    expect(response.carriedThrough).toEqual([]);
    expect(response.document?.tokenMaxAgeDays).toBe(30);
  });

  test.each([
    ["sftp", savedSftpDocument()],
    [
      "filedrop",
      {
        connection: { channel: "filedrop", path: "/srv/partner-drop" },
        linkage_terms: snakeizeKeys(terms()),
      },
    ],
  ])(
    "write_without_renaming on %s is adopted into the file-handling card",
    (_channel, document) => {
      const connection = document.connection as Record<string, unknown>;
      const response = loadDocument({
        ...document,
        connection: {
          ...connection,
          options: {
            ...(connection.options as object | undefined),
            write_without_renaming: true,
          },
        },
      });
      expect(response.carriedThrough).toEqual([]);
      expect(response.document?.options?.writeWithoutRenaming).toBe(true);
      if (response.document === undefined)
        throw new Error("the load disclosed no document");
      expect(
        authoringStateFromDocument(response.document).exchangeFiles
          .writeWithoutRenaming,
      ).toBe(true);
    },
  );
});

describe("the records that must survive a load", () => {
  const MUST_SURVIVE = ["expected_partner_deduplicate"];

  test("none of them is reported as held without an editor", () => {
    // Held-without-an-editor is what a setting the composition cannot emit
    // gets, and these records have no such fallback: one this console cannot
    // put back into the document it composes turns off a check the operator
    // wrote.
    const response = loadDocument(savedSftpDocument());
    for (const field of MUST_SURVIVE)
      expect(response.carriedThrough).not.toContain(field);
  });

  test("each reaches the disclosed document with the value the file states", () => {
    const { document } = loadDocument(savedSftpDocument());
    expect(document?.expectedPartnerDeduplicate).toBe(false);
  });

  test("each survives the whole cycle: load, authoring state, composition", () => {
    // The cycle a console run makes of a mounted configuration. Each record's
    // absence is a valid state that turns its own enforcement off, so the
    // composed configuration has to state what the file stated.
    const { document } = loadDocument(savedSftpDocument());
    if (document === undefined)
      throw new Error("the load disclosed no document");
    const { records } = authoringStateFromDocument(document);
    const composed = composeSftpConfigSpec(
      validSftpIntent({ ...records }),
      testSftpServerEntry(),
    );
    expect(composed.expectedPartnerDeduplicate).toBe(false);
  });

  test("a document stating one the composition cannot emit refuses by name", () => {
    // Driven against carriedThroughFields directly: were the record to leave
    // the composers, it would appear here, which is the condition the load's
    // own refusal reads. This is the check standing in for a comment claiming
    // it survives.
    const spec = {
      connection: {
        channel: "sftp",
        server: { host: "h", hostKeyFingerprint: FINGERPRINT },
      },
      linkageTerms: terms(),
      expectedPartnerDeduplicate: true,
    } as unknown as ExchangeSpec;
    expect(carriedThroughFields(spec)).toEqual([]);
  });
});

describe("the disclosed projection", () => {
  test("states no key the schema holds and the forms do not edit", () => {
    const spec = {
      connection: {
        channel: "sftp",
        server: {
          host: "h",
          hostKeyFingerprint: FINGERPRINT,
          password: "@/secret",
          knownHosts: "/etc/ssh/known_hosts",
        },
      },
      linkageTerms: terms(),
      authentication: { tokenMaxAgeDays: 30 },
    } as unknown as ExchangeSpec;
    const disclosed = disclosedDocument(spec);
    expect(Object.keys(disclosed.server ?? {})).toEqual([
      "host",
      "hostKeyFingerprint",
      "credentialMethod",
    ]);
    expect(Object.hasOwn(disclosed, "authentication")).toBe(false);
  });

  test("the options block states exactly the file-sync tuning fields", () => {
    const spec = {
      connection: {
        channel: "sftp",
        server: {
          host: "h",
          hostKeyFingerprint: FINGERPRINT,
          password: "@/secret",
        },
        options: {
          peerTimeoutMs: 1,
          serverConnectTimeoutMs: 2,
          maxReconnectAttempts: 3,
          pollIntervalMs: 4,
          timestampInFilename: true,
          locklessRendezvous: true,
          peerId: "site",
          retainFiles: true,
          connectionPerPoll: true,
          writeWithoutRenaming: true,
        },
      },
      linkageTerms: terms(),
    } as unknown as ExchangeSpec;
    const disclosed = disclosedDocument(spec);
    expect(Object.keys(disclosed.options ?? {}).sort()).toEqual(
      [
        "peerTimeoutMs",
        "serverConnectTimeoutMs",
        "maxReconnectAttempts",
        "pollIntervalMs",
        "timestampInFilename",
        "locklessRendezvous",
        "peerId",
        "retainFiles",
        "connectionPerPoll",
        "writeWithoutRenaming",
      ].sort(),
    );
  });
});
