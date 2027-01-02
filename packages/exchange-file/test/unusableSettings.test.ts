import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { ZodError } from "zod";

import { parseExchangeSpec } from "../src/exchangeSpec.ts";
import {
  parseUsableExchangeSpec,
  unusableSettings,
} from "../src/unusableSettings.ts";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Agency A",
  date: "2025-01-01",
  algorithm: "psi",
  linkage_strategy: "cascade",
  output: { expects_output: true, share_with_partner: true },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [
    {
      name: "SSN",
      elements: [
        {
          field: "ssn",
          transform: [{ function: "trim_whitespace", params: { foo: 1 } }],
        },
      ],
    },
  ],
};

const SFTP_SERVER = { host: "sftp.example.org", username: "agency-a" };

function sftp(server: object, options?: object): object {
  return {
    connection: {
      channel: "sftp",
      server: { ...SFTP_SERVER, ...server },
      ...(options !== undefined && { options }),
    },
    linkage_terms: LINKAGE_TERMS,
  };
}

function webrtc(server: object, rest: object = {}): object {
  return {
    connection: {
      channel: "webrtc",
      role: "inviter",
      server: { host: "peers.example.org", ...server },
      ...rest,
    },
    linkage_terms: LINKAGE_TERMS,
  };
}

function found(document: object): string[] {
  return unusableSettings(parseExchangeSpec(document), { document }).map(
    ({ path, message }) => `${path.join(".")}: ${message}`,
  );
}

const SECRET = "hunter2";
const HOST = "connection.server.host";
const PROVISION = "connection.server.provision";
const PRIVATE_KEY = "connection.server.privateKey";

describe("a setting no run can use is refused, naming it and the form it takes", () => {
  test.each<[string, object, string, string]>([
    [
      "a NUL in an sftp folder",
      sftp({ path: "/drop\0in" }),
      "connection.server.path",
      "Write its path without it.",
    ],
    [
      "a NUL in a shared folder",
      {
        connection: {
          channel: "filedrop",
          path: "/srv/drop\0",
        },
        linkage_terms: LINKAGE_TERMS,
      },
      "connection.path",
      "the folder holds a NUL character",
    ],
    [
      "an sftp host as a url",
      sftp({ host: `sftp://bob:${SECRET}@h/x` }),
      HOST,
      "Write only the name or address",
    ],
    [
      "an sftp host with a port",
      sftp({ host: "h:2222" }),
      HOST,
      "connection.server.port",
    ],
    ["an sftp host with a user", sftp({ host: "bob@h" }), HOST, "Write only"],
    ["an sftp host with spaces", sftp({ host: " h " }), HOST, "Write only"],
    [
      "an empty sftp username",
      sftp({ username: "" }),
      "connection.server.username",
      "Set it to your account name",
    ],
    [
      "a key path with no @",
      sftp({ private_key: "/keys/id_rsa" }),
      PRIVATE_KEY,
      "write @ followed by its path",
    ],
    [
      "junk for a key",
      sftp({ private_key: `${SECRET}junk` }),
      PRIVATE_KEY,
      "write @ followed by its path",
    ],
    [
      "a webrtc host as a url",
      webrtc({ host: `https://bob:${SECRET}@h/x` }),
      HOST,
      "Set `host` to the hostname alone",
    ],
    [
      "a webrtc host with a port",
      webrtc({ host: "h:443" }),
      HOST,
      "Write only the name or address",
    ],
    [
      "a webrtc port of 0",
      webrtc({ port: 0 }),
      "connection.server.port",
      "between 1 and 65535",
    ],
    [
      "a webrtc path with no slash",
      webrtc({ path: "api" }),
      "connection.server.path",
      'must start with "/"',
    ],
    [
      "a webrtc path with a query",
      webrtc({ path: `/api?key=${SECRET}` }),
      "connection.server.path",
      'must start with "/"',
    ],
    [
      "a provision host as a url",
      sftp({ provision: { host: "https://h/x" } }),
      `${PROVISION}.host`,
      "bare host name",
    ],
    [
      "an empty provision bearer",
      webrtc({ provision: { host: "h.example", auth: { bearer: "" } } }),
      `${PROVISION}.auth.bearer`,
      "is empty",
    ],
    [
      "a provision bearer with a space",
      sftp({
        provision: { host: "h.example", auth: { bearer: `${SECRET} x` } },
      }),
      `${PROVISION}.auth.bearer`,
      "holds a space",
    ],
    [
      "a password naming no file",
      sftp({ password: "@" }),
      "connection.server.password",
      "Write @ followed by the path",
    ],
    [
      "a host key pin naming no file",
      sftp({ host_key_fingerprint: "@" }),
      "connection.server.hostKeyFingerprint",
      "Write @ followed by the path",
    ],
    [
      "a host key pin in a list naming no file",
      sftp({ host_key_fingerprint: ["@pin", "@"] }),
      "connection.server.hostKeyFingerprint.1",
      "Write @ followed by the path",
    ],
    [
      "a turn credential naming no file",
      webrtc(
        {},
        { turn: [{ url: "turn:t.example", username: "u", credential: "@" }] },
      ),
      "connection.turn.0.credential",
      "Write @ followed by the path",
    ],
    [
      "a relay port past 65535",
      webrtc({}, { turn: [{ url: "turn:t.example:99999" }] }),
      "connection.turn.0.url",
      "from 1 to 65535",
    ],
    [
      "a relay port of letters",
      webrtc({}, { turn: [{ url: `turn:t.example:${SECRET}` }] }),
      "connection.turn.0.url",
      "from 1 to 65535",
    ],
    [
      "a stun port of 0",
      webrtc({}, { stun: ["stun:s.example", "stun:s.example:0"] }),
      "connection.stun.1",
      "from 1 to 65535",
    ],
    [
      "a peer_id with a slash",
      sftp({}, { peer_id: "a/b", timestamp_in_filename: true }),
      "connection.options.peerId",
      "cannot hold a /",
    ],
    [
      "a peer_id with a NUL",
      sftp({}, { peer_id: "a\0b", timestamp_in_filename: true }),
      "connection.options.peerId",
      "NUL",
    ],
    [
      "a peer_id starting with ._",
      sftp({}, { peer_id: "._site-a", timestamp_in_filename: true }),
      "connection.options.peerId",
      "cannot start with ._",
    ],
    [
      "a peer_id with fields starting with ._",
      sftp({}, { peer_id: "._%Y%m%d-%K", timestamp_in_filename: true }),
      "connection.options.peerId",
      "cannot start with ._",
    ],
  ])("%s", (_name, document, setting, form) => {
    const refusals = found(document);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(
      new RegExp(`^${setting.replaceAll(".", "\\.")}: .*\\.$`),
    );
    expect(refusals[0]).toContain(form);
    expect(refusals[0]).not.toContain(SECRET);
    expect(() => parseUsableExchangeSpec(document, () => ({}))).toThrow(
      ZodError,
    );
  });

  test("a misspelled cleaning step is found at its place in the file", () => {
    const [refusal] = found({
      ...sftp({}),
      standardization: [
        { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
      ],
    });
    expect(refusal).toMatch(
      /^standardization\.0\.steps\.0\.function: .*"trim"/,
    );
  });

  test("every setting is listed, not the first alone", () => {
    expect(
      found(sftp({ host: "h:22", username: "", private_key: "x" })),
    ).toHaveLength(3);
  });

  test.each<[string, object, string[]]>([
    [
      "a signaling port and path",
      webrtc({ port: 0, path: "bad" }),
      ["connection.server.port", "connection.server.path"],
    ],
    [
      "a provision host and username",
      sftp({
        provision: {
          host: "https://h/x",
          auth: { username: "a:b", password: "p" },
        },
      }),
      [`${PROVISION}.host`, `${PROVISION}.auth.username`],
    ],
    [
      "a username beside a placeholder provision host",
      sftp({
        provision: {
          host: "REPLACE_WITH_HOST",
          auth: { username: "a:b", password: "p" },
        },
      }),
      [`${PROVISION}.auth.username`],
    ],
  ])("each field of one block is judged: %s", (_name, document, settings) => {
    expect(found(document).map((refusal) => refusal.split(": ")[0])).toEqual(
      settings,
    );
  });
});

describe("a setting a run can use is taken", () => {
  test.each<[string, object]>([
    ["a host name", sftp({ host: "sftp-1.example.org" })],
    ["an IPv4 address", sftp({ host: "192.0.2.7" })],
    ["an IPv6 address", sftp({ host: "2001:db8::7" })],
    ["a line break in an sftp folder", sftp({ path: "/drop\r\nin" })],
    [
      "a line break in a shared folder",
      {
        connection: { channel: "filedrop", path: "/srv/drop\nin" },
        linkage_terms: LINKAGE_TERMS,
      },
    ],
    [
      "a zero-width or text-direction character in an sftp folder",
      sftp({ path: "/dr\u200bop\u202e" }),
    ],
    ["a key file", sftp({ private_key: "@~/.ssh/id_ed25519" })],
    [
      "an OpenSSH key",
      sftp({ private_key: "-----BEGIN OPENSSH PRIVATE KEY-----\nAA" }),
    ],
    ["a PuTTY key", sftp({ private_key: "PuTTY-User-Key-File-2: ssh-rsa" })],
    [
      "placeholders",
      sftp({
        host: "REPLACE_WITH_HOST",
        username: "REPLACE_WITH_USER",
        private_key: "REPLACE_WITH_SSH_PRIVATE_KEY",
      }),
    ],
    [
      "a provision credential in a file",
      sftp({ provision: { host: "h.example", auth: { bearer: "@./token" } } }),
    ],
    [
      "a create-mode provision block no call could be made with",
      sftp({
        provision: {
          mode: "create",
          host: "https://h/x",
          path: "no-slash",
          auth: { bearer: "@" },
        },
      }),
    ],
    [
      "a bracketed webrtc host",
      webrtc({ host: "[2001:db8::7]", port: 9000, path: "/psi" }),
    ],
    [
      "relay urls with and without ports",
      webrtc(
        {},
        {
          turn: [
            { url: "turn:[2001:db8::1]:3478?transport=tcp" },
            { url: "turns:t.example" },
          ],
          stun: ["stun:s.example:65535", "stun:[2001:db8::1]"],
        },
      ),
    ],
    [
      "a peer_id with fields",
      sftp({}, { peer_id: "site a_%Y-%K", timestamp_in_filename: true }),
    ],
  ])("%s", (_name, document) => {
    expect(found(document)).toEqual([]);
    expect(() => parseUsableExchangeSpec(document, () => ({}))).not.toThrow();
  });

  test("the partner's relay in invitation_relay keeps its answer", () => {
    expect(
      found(webrtc({}, { invitation_relay: { stun: ["stun:s.example:0"] } })),
    ).toEqual([]);
  });

  test("every configuration a shipped build wrote", () => {
    const shipped = new URL("../../testkit/shipped/", import.meta.url);
    const files = readdirSync(shipped, {
      recursive: true,
      encoding: "utf8",
    }).filter((name) => name.endsWith(".alcove.yaml"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(new URL(file, shipped), "utf8");
      expect(found(parseSensitiveYaml(text, file) as object), file).toEqual([]);
    }
  });
});

describe("a relay entry is named by its place in the file", () => {
  const document = webrtc(
    {},
    {
      turn: [
        { url: "turn:a.example,b.example", username: "u", credential: "@" },
        { provider: "cloudflare", key_id: "k".repeat(32), api_token: "@" },
        { url: "turn:c.example:0" },
      ],
      stun: ["stun:a.example,b.example", "stun:c.example:0,d.example:0"],
    },
  );

  test("where the document is given, once however many urls it joins", () => {
    expect(
      unusableSettings(parseExchangeSpec(document), { document }).map(
        ({ path }) => path.join("."),
      ),
    ).toEqual([
      "connection.turn.0.credential",
      "connection.turn.1.apiToken",
      "connection.turn.2.url",
      "connection.stun.1",
    ]);
  });

  test("and by its list alone where the document is not", () => {
    expect(
      new Set(
        unusableSettings(parseExchangeSpec(document)).map(({ path }) =>
          path.join("."),
        ),
      ),
    ).toEqual(new Set(["connection.turn", "connection.stun"]));
  });
});

describe("what a command leaves out", () => {
  const spec = parseExchangeSpec({
    ...sftp(
      { host: "h:22", provision: { host: "https://h/x" } },
      { peer_id: "a/b", timestamp_in_filename: true },
    ),
    standardization: [
      { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
    ],
  });
  const left = (...unread: string[]) =>
    unusableSettings(spec, { unread: new Set(unread) }).map(({ path }) =>
      path.join("."),
    );

  test("a setting not read is left out with everything under it", () => {
    expect(left("connection.server", "standardization")).toEqual([
      "connection.options.peerId",
    ]);
    expect(
      left("connection.server.provision", "connection.options.peer_id"),
    ).toEqual([HOST, "standardization.0.steps.0.function"]);
  });

  test("a missing sftp username is refused unless it may be absent", () => {
    const { connection } = parseExchangeSpec({
      connection: { channel: "sftp", server: { host: "h.example" } },
      linkage_terms: LINKAGE_TERMS,
    });
    expect(unusableSettings({ connection })).toEqual([
      {
        path: ["connection", "server", "username"],
        message: expect.stringContaining(
          "Set it to your account name",
        ) as string,
      },
    ]);
    expect(
      unusableSettings({ connection }, { usernameMayBeAbsent: true }),
    ).toEqual([]);
    expect(
      unusableSettings(
        { connection: parseExchangeSpec(sftp({ username: "" })).connection },
        { usernameMayBeAbsent: true },
      ),
    ).toHaveLength(1);
  });
});

describe("connection.provider_options", () => {
  const withOptions = (channel: "sftp" | "webrtc", options: object): object => {
    const config = (channel === "sftp" ? sftp({}) : webrtc({})) as {
      connection: object;
    };
    Object.assign(config.connection, { provider_options: options });
    return config;
  };

  test.each<[string, unknown, string]>([
    ["keepaliveInterval", "often", "is not a number"],
    ["keepaliveInterval", null, "is not a number"],
    ["keepaliveInterval", "@interval", "is not a number"],
    ["keepaliveCountMax", true, "is not a number"],
    ["strictVendor", "yes", "is not true or false"],
    ["algorithms", "aes256-ctr", "does not name the kinds"],
    ["algorithms", ["aes256-ctr"], "does not name the kinds"],
  ])("refuses %s: %j", (name, value, reason) => {
    const refusals = found(withOptions("sftp", { [name]: value }));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain(
      `connection.providerOptions: ${name} ${reason}`,
    );
  });

  describe.each([
    ["cipher", "cipher: [aes256-gcm@openssh.com, aes256-ctr]"],
    ["hmac", "hmac: [hmac-sha2-256, hmac-sha2-512]"],
    ["kex", "kex: [ecdh-sha2-nistp256, ecdh-sha2-nistp384]"],
    ["compress", "compress: [zlib@openssh.com, none]"],
  ])("algorithms.%s", (kind, example) => {
    const foundFor = (value: unknown) =>
      found(withOptions("sftp", { algorithms: { [kind]: value } }));

    test.each([
      ["one name", SECRET],
      ["one @path", `@${SECRET}`],
      ["a blank value", null],
      ["an empty string", ""],
      ["a number", 8128],
      ["true", true],
    ])(
      "refuses %s, showing the list form and not the value",
      (_form, value) => {
        expect(foundFor(value)).toEqual([
          `connection.providerOptions: ${kind} under algorithms is not a list. ` +
            "Write the algorithm names in square brackets, for example " +
            `${example}.`,
        ]);
      },
    );

    test.each([
      ["a list", ["a-name"]],
      ["a list with an @path entry", ["@names"]],
      ["an empty list", []],
      ["append", { append: ["a-name"] }],
      ["prepend", { prepend: "a-name" }],
      ["remove", { remove: ["a-name"] }],
      ["a map with none of the three", {}],
    ])("takes %s", (_form, value) => {
      expect(foundFor(value)).toEqual([]);
    });
  });

  test("refuses each kind of algorithm that is not a list", () => {
    expect(
      found(
        withOptions("sftp", {
          algorithms: { cipher: "a", hmac: ["b"], kex: null },
        }),
      ),
    ).toEqual([
      expect.stringContaining(": cipher under algorithms is not a list"),
      expect.stringContaining(": kex under algorithms is not a list"),
    ]);
  });

  test("takes each option in its own type, and a name it does not know", () => {
    expect(
      found(
        withOptions("sftp", {
          keepaliveInterval: 10000,
          keepaliveCountMax: 3,
          strictVendor: false,
          algorithms: { cipher: ["aes256-ctr"] },
          readyTimeout: "often",
        }),
      ),
    ).toEqual([]);
  });

  test.each(["sftp", "webrtc"] as const)(
    "refuses an @ with no file after it anywhere in the map on %s",
    (channel) => {
      for (const options of [
        { algorithms: { cipher: ["aes256-ctr", "@"] } },
        { note: "@" },
      ]) {
        const refusals = found(withOptions(channel, options));
        expect(refusals).toHaveLength(1);
        expect(refusals[0]).toContain(
          "connection.providerOptions: an option here is an @ with no file",
        );
      }
      expect(
        found(withOptions(channel, { algorithms: { cipher: ["@cipher"] } })),
      ).toEqual([]);
    },
  );

  test("judges no option's type on webrtc, where nothing uses the map", () => {
    expect(
      found(withOptions("webrtc", { keepaliveInterval: "often" })),
    ).toEqual([]);
  });
});
