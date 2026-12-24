import { expect, test } from "vitest";
import type { ServerProvision } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

import { connectionOverKeptServer } from "../../../src/commands/acceptKeptServer";
import { connectionFromURL } from "../../../src/connectionFromUrl";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import { sampleTerms } from "../../invitationDisplayTestSupport";
import { platformAbsolutePath } from "../../platformPaths";

const OPTIONS = {
  configFile: platformAbsolutePath("/srv/exchange/alcove.yaml"),
} as CommonBootstrapOptions;

const START: ServerProvision = { host: "wake.example.org", path: "/start" };

function keptWith(provision: ServerProvision, port?: number): ExchangeSpec {
  return {
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        ...(port !== undefined && { port }),
        provision,
      },
    },
    linkageTerms: sampleTerms("Agency B"),
  };
}

function provisionTaken(
  url: string,
  kept: ExchangeSpec,
): ServerProvision | undefined {
  const connection = connectionOverKeptServer(
    connectionFromURL(new URL(url), {}),
    kept,
    OPTIONS,
  );
  return connection.channel === "sftp"
    ? connection.server.provision
    : undefined;
}

test.each([
  { url: "sftp://SFTP.example.org/drop", port: undefined },
  { url: "sftp://sftp.example.org:22/drop", port: undefined },
  { url: "sftp://sftp.example.org/drop", port: 22 },
  { url: "sftp://sftp.example.org:2222/drop", port: 2222 },
])("$url over a kept port $port takes the kept block", ({ url, port }) => {
  expect(provisionTaken(url, keptWith(START, port))).toEqual(START);
});

test.each([
  { url: "sftp://other.example.org/drop", port: undefined },
  { url: "sftp://sftp.example.org.evil.example/drop", port: undefined },
  { url: "sftp://sftp.example.org:2222/drop", port: undefined },
  { url: "sftp://sftp.example.org/drop", port: 2222 },
])(
  "$url over a kept port $port takes no block and reads no credential",
  ({ url, port }) => {
    const kept = keptWith(
      { ...START, auth: { bearer: "@no-such-bearer" } },
      port,
    );
    expect(provisionTaken(url, kept)).toBeUndefined();
  },
);

test("a create-mode block is not taken, nor its credential read", () => {
  const kept = keptWith({
    ...START,
    mode: "create",
    auth: { bearer: "@no-such-bearer" },
  });
  expect(
    provisionTaken("sftp://sftp.example.org/drop", kept),
  ).toBeUndefined();
});
