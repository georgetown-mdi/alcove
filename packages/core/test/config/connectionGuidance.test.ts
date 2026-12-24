import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import YAML from "yaml";
import { ZodError } from "zod";

import {
  DEFAULT_MAX_RECONNECT_ATTEMPTS,
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_PEER_TIMEOUT_MS,
} from "@alcove/connection-settings/connection";
import {
  CONNECTION_BLOCK_DOC_URL,
  CONNECTION_BLOCK_NOTICE,
  FILE_SYNC_INACTIVITY_LINES,
} from "../../src/config/connectionGuidance.ts";
import { serializeExchangeDocument as write } from "../../src/config/exchangeDocument.ts";
import { parseExchangeSpec } from "../../src/config/exchangeSpec.ts";
import type { ExchangeSpec } from "../../src/config/exchangeSpec.ts";
import {
  DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  DEFAULT_PEER_TIMEOUT_MS,
  DEFAULT_FILEDROP_POLLING_FREQUENCY_MS,
  DEFAULT_SFTP_POLLING_FREQUENCY_MS,
} from "@alcove/connection-settings/waitDefaults";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

/** The placeholder connection block an offline `alcove invite` writes. */
function placeholderSpec(): ExchangeSpec {
  return {
    connection: {
      channel: "sftp",
      server: { host: "REPLACE_WITH_SFTP_HOST", username: "REPLACE_WITH_USER" },
    },
    linkageTerms: getDefaultLinkageTerms("Agency A"),
  };
}

/**
 * Un-comment the guidance block the writer attaches, returning it as loadable
 * YAML: the `#` markers and one space of the comment indent come off each line,
 * and the prose lines (which are not `key: value`) are dropped.
 */
function uncommentedOptions(raw: string): string {
  return raw
    .split("\n")
    .filter((line) => /^\s*#\s+\S+:( |$)/.test(line))
    .map((line) => line.replace(/^(\s*)#\s?/, "$1"))
    .join("\n");
}

test("the written connection block names every channel and the block for each", () => {
  const raw = write(placeholderSpec());
  expect(raw).toContain("# How to reach your exchange partner.");
  expect(raw).toContain("sftp, filedrop");
  expect(raw).toContain("webrtc");
  expect(raw).toContain(`# ${CONNECTION_BLOCK_DOC_URL}`);
});

test("the written connection block shows the tuning commented at its defaults", () => {
  const raw = write(placeholderSpec());
  expect(raw).toContain(
    `#   poll_interval_ms: ${DEFAULT_SFTP_POLLING_FREQUENCY_MS}`,
  );
  expect(raw).toContain(
    `#   server_connect_timeout_ms: ${DEFAULT_SERVER_CONNECT_TIMEOUT_MS}`,
  );
  expect(raw).toContain(`#   peer_timeout_ms: ${DEFAULT_PEER_TIMEOUT_MS}`);
  expect(raw).toContain(
    `#   inactivity_timeout_ms: ${DEFAULT_PEER_INACTIVITY_TIMEOUT_MS}`,
  );
  expect(raw).toContain(
    `#   max_reconnect_attempts: ${DEFAULT_MAX_RECONNECT_ATTEMPTS}`,
  );
  for (const line of FILE_SYNC_INACTIVITY_LINES)
    expect(raw).toContain(`# ${line}`);
  // Commented, so the config still takes whatever the running version defaults
  // to: nothing in the block is active.
  const parsed = parseExchangeSpec(YAML.parse(raw));
  expect(parsed.connection).toEqual(placeholderSpec().connection);
});

test("the commented tuning example loads once the operator uncomments it", () => {
  const raw = write(placeholderSpec());
  const enabled = YAML.parse(
    "connection:\n  channel: sftp\n  server:\n    host: h\n    username: u\n" +
      uncommentedOptions(raw) +
      "\n",
  ) as Record<string, unknown>;
  const spec = parseExchangeSpec({
    ...enabled,
    linkage_terms: YAML.parse(YAML.stringify(placeholderSpec().linkageTerms)),
  });
  expect(spec.connection).toMatchObject({
    channel: "sftp",
    options: {
      pollIntervalMs: DEFAULT_SFTP_POLLING_FREQUENCY_MS,
      serverConnectTimeoutMs: DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
      peerTimeoutMs: DEFAULT_PEER_TIMEOUT_MS,
      maxReconnectAttempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
    },
  });
});

test("a webrtc block shows only the two peer waits, the options it reads", () => {
  const raw = write({
    connection: {
      channel: "webrtc",
      server: { host: "api.peerjs.com", port: 443 },
      role: "acceptor",
    },
    linkageTerms: getDefaultLinkageTerms("Agency A"),
  });
  expect(raw).not.toContain("poll_interval_ms");
  expect(raw).not.toContain("server_connect_timeout_ms");
  expect(raw).not.toContain("max_reconnect_attempts");
  // The webrtc transport's own arrival default, not the file-sync hour.
  expect(raw).toContain(
    `#   peer_timeout_ms: ${DEFAULT_WEBRTC_PEER_TIMEOUT_MS}`,
  );
  expect(raw).not.toContain(`peer_timeout_ms: ${DEFAULT_PEER_TIMEOUT_MS}`);
  expect(raw).toContain(
    `#   inactivity_timeout_ms: ${DEFAULT_PEER_INACTIVITY_TIMEOUT_MS}`,
  );
  expect(raw).toContain(
    "# During matching, each sign from the partner that it is still working\n" +
      "  # restarts the inactivity_timeout_ms wait, and the run ends after\n" +
      "  # 2 minutes with nothing from the partner.",
  );
  // Offering the field would mislead: a webrtc connection does not read it, so
  // the load refuses the file naming the line rather than running as though the
  // operator had never written it.
  const withPoll = () =>
    parseExchangeSpec({
      ...(YAML.parse(raw) as Record<string, unknown>),
      connection: {
        channel: "webrtc",
        server: { host: "api.peerjs.com", port: 443 },
        role: "acceptor",
        options: { poll_interval_ms: 250 },
      },
    });
  expect(withPoll).toThrow(ZodError);
  expect(withPoll).toThrow("poll_interval_ms");
});

test("a seeded options block keeps its own fields and is not shown them twice", () => {
  const raw = write({
    connection: {
      channel: "filedrop",
      inboundPath: "/mnt/from-partner",
      outboundPath: "/mnt/to-partner",
      options: {
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
        pollIntervalMs: 750,
      },
    },
    linkageTerms: getDefaultLinkageTerms("Agency A"),
  });
  // The seeded value stands, and the example does not offer the field again.
  expect(raw).toContain("poll_interval_ms: 750");
  expect(raw).not.toContain("# poll_interval_ms:");
  // The fields the seeded block leaves unset are still offered, indented under
  // the live `options` key rather than beside it.
  expect(raw).toContain(`    # peer_timeout_ms: ${DEFAULT_PEER_TIMEOUT_MS}`);
  const parsed = parseExchangeSpec(YAML.parse(raw));
  expect(parsed.connection).toMatchObject({
    options: { pollIntervalMs: 750, retainFiles: true },
  });
});

test("a filedrop block shows the filedrop poll default, not the sftp one", () => {
  const raw = write({
    connection: { channel: "filedrop", path: "/mnt/drop" },
    linkageTerms: getDefaultLinkageTerms("Agency A"),
  });
  expect(DEFAULT_FILEDROP_POLLING_FREQUENCY_MS).not.toBe(
    DEFAULT_SFTP_POLLING_FREQUENCY_MS,
  );
  expect(raw).toContain(
    `#   poll_interval_ms: ${DEFAULT_FILEDROP_POLLING_FREQUENCY_MS}`,
  );
  expect(raw).not.toContain(
    `poll_interval_ms: ${DEFAULT_SFTP_POLLING_FREQUENCY_MS}`,
  );
});

test("a webrtc config whose author set no server_connect_timeout_ms is written back without it", () => {
  const spec = parseExchangeSpec({
    connection: {
      channel: "webrtc",
      server: { host: "api.peerjs.com" },
      options: { peer_timeout_ms: 45000 },
    },
    linkage_terms: YAML.parse(YAML.stringify(placeholderSpec().linkageTerms)),
  });
  const raw = write(spec);
  expect(raw).toContain("peer_timeout_ms: 45000");
  expect(raw).not.toContain("server_connect_timeout_ms");
});

test("the notice and the config comment name a section of the reference that exists", () => {
  const fragment = CONNECTION_BLOCK_DOC_URL.split("#")[1];
  expect(CONNECTION_BLOCK_NOTICE).toContain(CONNECTION_BLOCK_DOC_URL);
  const reference = fs.readFileSync(
    path.join(import.meta.dirname, "../../../../docs/EXCHANGE_REFERENCE.md"),
    "utf8",
  );
  const headings = reference
    .split(/\r?\n/)
    .filter((line) => line.startsWith("#"))
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .toLowerCase()
        .replace(/[^\w\s-]/g, "")
        .replace(/\s/g, "-"),
    );
  expect(headings).toContain(fragment);
});
