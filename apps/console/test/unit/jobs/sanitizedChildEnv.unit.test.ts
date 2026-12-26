import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { PROXY_VARIABLES } from "@alcove/testkit/connectProxy";
import { sanitizedChildEnv } from "@jobs/cliDriver";

import { stubPlatform } from "../../utils/stubPlatform";

const FORWARDED = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "TZ",
  "OPENSSL_CONF",
  "OPENSSL_MODULES",
  "NODE_EXTRA_CA_CERTS",
  "NODE_OPTIONS",
  ...PROXY_VARIABLES,
  "ALCOVE_SIGNING_DIR",
  "XDG_CONFIG_HOME",
];

/** What each variable is set to; the signing folder's is absolute, as the
 * child is handed it. */
const valueOf = (name: string): string =>
  name === "ALCOVE_SIGNING_DIR"
    ? path.resolve(`value of ${name}`)
    : `value of ${name}`;

const FORWARDED_ON_WINDOWS = [
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERPROFILE",
];

describe("sanitizedChildEnv", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  test("a CLI process the console starts runs under the server's OpenSSL configuration", () => {
    vi.stubEnv("OPENSSL_CONF", "/etc/alcove/fips-only.cnf");
    vi.stubEnv("OPENSSL_MODULES", "/usr/lib64/ossl-modules");

    const env = sanitizedChildEnv();

    expect(env["OPENSSL_CONF"]).toBe("/etc/alcove/fips-only.cnf");
    expect(env["OPENSSL_MODULES"]).toBe("/usr/lib64/ossl-modules");
  });

  test("forwards the allowlisted variables and nothing else", () => {
    for (const name of FORWARDED) vi.stubEnv(name, valueOf(name));
    vi.stubEnv("JOB_DATA_ROOT", "/data");
    vi.stubEnv("SFTP_PASSWORD", "not-a-real-password");
    vi.stubEnv("OPENSSL_ENGINES", "/usr/lib64/engines-3");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    vi.stubEnv("NODE_PATH", "/opt/node_modules");

    const env = sanitizedChildEnv();

    expect(Object.keys(env).sort()).toEqual([...FORWARDED].sort());
    for (const name of FORWARDED) expect(env[name]).toBe(valueOf(name));
  });

  test.each([
    { platform: "win32", forwarded: [...FORWARDED, ...FORWARDED_ON_WINDOWS] },
    { platform: "linux", forwarded: FORWARDED },
    { platform: "darwin", forwarded: FORWARDED },
  ] as const)(
    "on $platform it forwards the variables Windows sets only where it is Windows",
    ({ platform, forwarded }) => {
      for (const name of [...FORWARDED, ...FORWARDED_ON_WINDOWS])
        vi.stubEnv(name, valueOf(name));
      vi.stubEnv("APPDATA", "C:\\Users\\dana\\AppData\\Roaming");
      vi.stubEnv("PSModulePath", "C:\\Modules");
      stubPlatform(platform);

      expect(sanitizedChildEnv()).toEqual(
        Object.fromEntries(forwarded.map((name) => [name, valueOf(name)])),
      );
    },
  );

  test("the signing folder reaches the child as the path the console reads, whatever folder it runs in", () => {
    vi.stubEnv("ALCOVE_SIGNING_DIR", "signing");

    expect(sanitizedChildEnv()["ALCOVE_SIGNING_DIR"]).toBe(
      path.resolve("signing"),
    );
  });

  test("an empty signing folder variable stays unset to the child", () => {
    vi.stubEnv("ALCOVE_SIGNING_DIR", "");

    expect(sanitizedChildEnv()["ALCOVE_SIGNING_DIR"]).toBe("");
  });

  test("an OpenSSL variable the server lacks is absent from the child", () => {
    vi.stubEnv("OPENSSL_CONF", undefined);
    vi.stubEnv("OPENSSL_MODULES", undefined);

    const env = sanitizedChildEnv();

    expect("OPENSSL_CONF" in env).toBe(false);
    expect("OPENSSL_MODULES" in env).toBe(false);
  });
});
