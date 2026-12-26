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
    for (const name of FORWARDED) vi.stubEnv(name, `value of ${name}`);
    vi.stubEnv("JOB_DATA_ROOT", "/data");
    vi.stubEnv("SFTP_PASSWORD", "not-a-real-password");
    vi.stubEnv("OPENSSL_ENGINES", "/usr/lib64/engines-3");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    vi.stubEnv("NODE_PATH", "/opt/node_modules");

    const env = sanitizedChildEnv();

    expect(Object.keys(env).sort()).toEqual([...FORWARDED].sort());
    for (const name of FORWARDED) expect(env[name]).toBe(`value of ${name}`);
  });

  test.each([
    { platform: "win32", forwarded: [...FORWARDED, ...FORWARDED_ON_WINDOWS] },
    { platform: "linux", forwarded: FORWARDED },
    { platform: "darwin", forwarded: FORWARDED },
  ] as const)(
    "on $platform it forwards the variables Windows sets only where it is Windows",
    ({ platform, forwarded }) => {
      for (const name of [...FORWARDED, ...FORWARDED_ON_WINDOWS])
        vi.stubEnv(name, `value of ${name}`);
      vi.stubEnv("APPDATA", "C:\\Users\\dana\\AppData\\Roaming");
      vi.stubEnv("PSModulePath", "C:\\Modules");
      stubPlatform(platform);

      expect(sanitizedChildEnv()).toEqual(
        Object.fromEntries(forwarded.map((name) => [name, `value of ${name}`])),
      );
    },
  );

  test("an OpenSSL variable the server lacks is absent from the child", () => {
    vi.stubEnv("OPENSSL_CONF", undefined);
    vi.stubEnv("OPENSSL_MODULES", undefined);

    const env = sanitizedChildEnv();

    expect("OPENSSL_CONF" in env).toBe(false);
    expect("OPENSSL_MODULES" in env).toBe(false);
  });
});
