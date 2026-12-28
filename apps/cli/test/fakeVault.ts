// An in-memory stand-in for the parts of a Vault or OpenBao server the CLI's
// key store calls: Kubernetes sign-in and one KV version 2 secret. Its answers
// copy what a real OpenBao 2.7.3 dev server returned for the same requests: a
// missing secret is a 404, a deleted one a 404 stating its latest version, and
// a check-and-set naming a version other than the current one is a 400 with
// the engine's own error text, and a request made with an expired, revoked or
// unknown token is a 403 "permission denied", as is one the policy denies.
// The tests vaultKeyStore.test.ts and doctorKeyStore.test.ts run on both hold
// it to a real server (openBaoVault.ts), including its answer to
// `sys/capabilities-self`: the capabilities of each path asked, under `data`.
// Not measured: a HashiCorp Vault server, and the capability a write to a
// deleted secret needs, which the fake does not check.

/** One request a server under test answered. */
export interface FakeVaultRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * A server holding one KV version 2 secret, signing in one role, that the
 * key store's tests run against: {@link fakeVault}, or a real OpenBao server
 * (openBaoVault.ts).
 */
export interface VaultServer {
  /** The origin a key store config names. */
  address: string;
  /** The secret's path under the `secret` mount. */
  path: string;
  /** The Kubernetes auth method's mount a key store config names. */
  authMount: string;
  /** The Kubernetes auth role a key store config names. */
  readonly role: string;
  /** Two service account tokens the role accepts, the second a rotated one. */
  serviceAccountTokens: readonly [string, string];
  /** The fetch a key store reaches the server with, recording each request. */
  fetch: typeof fetch;
  requests: FakeVaultRequest[];
  /** The current `key_file` field, or `undefined` where none is stored. */
  stored(): Promise<string | undefined> | string | undefined;
  /** Store `keyFile` as a new version, as an operator seeding the secret. */
  seed(keyFile: string): Promise<void> | void;
  /** Delete the current version; the next write names its number. */
  deleteCurrent(): Promise<void> | void;
  /** End every token issued so far; the next sign-in issues a new one. */
  expireTokens(): Promise<void> | void;
  /**
   * Grant exactly `capabilities` on the secret's path to the sign-ins
   * {@link role} makes after this call.
   */
  setCapabilities(capabilities: string[]): Promise<void> | void;
}

/** What a test sets on, and reads off, a {@link fakeVault}. */
export interface FakeVault extends VaultServer {
  stored(): string | undefined;
  seed(keyFile: string): void;
  /** Store a new version holding `fields` and no `key_file`. */
  seedOtherFields(fields: Record<string, string>): void;
  deleteCurrent(): void;
  /** Answer the next requests with these instead of the server's own. */
  failNext(...answers: Array<{ status: number; body: unknown }>): void;
  expireTokens(): void;
  /**
   * What `sys/capabilities-self` states a token has on the secret, or
   * `"refused"` for a policy that does not allow asking. Every other path
   * is `deny`.
   */
  setCapabilities(capabilities: string[] | "refused"): void;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** A fake server holding one secret at `path`, signing in `role`. */
export function fakeVault(
  options: {
    path?: string;
    role?: string;
    clientToken?: string;
  } = {},
): FakeVault {
  const path = options.path ?? "alcove/agency-b";
  const secretPath = `/v1/secret/data/${path}`;
  const role = options.role ?? "alcove-agency-b";
  const authMount = "kubernetes";
  const clientToken = options.clientToken ?? "fake-vault-client-token";
  const validTokens = new Set([clientToken]);
  let signIns = 0;
  const versions: Array<Record<string, string> | undefined> = [];
  const requests: FakeVaultRequest[] = [];
  const injected: Array<{ status: number; body: unknown }> = [];
  const secretPolicyPath = secretPath.replace(/^\/v1\//, "");
  let capabilities: string[] | "refused" = ["read", "update"];

  const current = () => versions.at(-1);

  async function answer(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const url = new URL(String(input));
    const headers = Object.fromEntries(
      Object.entries((init?.headers as Record<string, string>) ?? {}),
    );
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const method = init?.method ?? "GET";
    requests.push({ method, path: url.pathname, headers, body });
    const next = injected.shift();
    if (next !== undefined) return json(next.status, next.body);

    if (url.pathname === `/v1/auth/${authMount}/login`) {
      if (body?.role !== role || typeof body?.jwt !== "string")
        return json(400, { errors: [`invalid role name "${body?.role}"`] });
      signIns += 1;
      const issued = signIns === 1 ? clientToken : `${clientToken}-${signIns}`;
      validTokens.add(issued);
      return json(200, { auth: { client_token: issued } });
    }
    if (!validTokens.has(headers["X-Vault-Token"] ?? ""))
      return json(403, { errors: ["permission denied"] });
    if (url.pathname === "/v1/sys/capabilities-self" && method === "POST") {
      if (capabilities === "refused")
        return json(403, { errors: ["permission denied"] });
      const granted = capabilities;
      const paths: unknown[] = Array.isArray(body?.paths) ? body.paths : [];
      return json(200, {
        data: Object.fromEntries(
          paths.map((asked) => [
            String(asked),
            asked === secretPolicyPath ? granted : ["deny"],
          ]),
        ),
      });
    }
    if (url.pathname !== secretPath)
      return json(403, {
        errors: ["1 error occurred:\n\t* permission denied\n\n"],
      });
    if (method === "GET") {
      const value = current();
      if (value === undefined)
        return versions.length === 0
          ? json(404, { errors: [] })
          : json(404, {
              data: { data: null, metadata: { version: versions.length } },
            });
      return json(200, {
        data: {
          data: value,
          metadata: { version: versions.length },
        },
      });
    }
    const cas = body?.options?.cas;
    if (typeof cas === "number" && cas !== versions.length)
      return json(400, {
        errors: ["check-and-set parameter did not match the current version"],
      });
    versions.push(body?.data);
    return json(200, { data: { version: versions.length } });
  }

  return {
    address: "https://vault.example.org:8200",
    path,
    authMount,
    role,
    serviceAccountTokens: [
      "eyJfake-service-account-token-for-tests",
      "eyJfake-rotated-service-account-token-for-tests",
    ],
    fetch: answer as typeof fetch,
    requests,
    stored: () => current()?.key_file,
    seed: (keyFile) => void versions.push({ key_file: keyFile }),
    seedOtherFields: (fields) => void versions.push(fields),
    deleteCurrent: () => {
      versions[versions.length - 1] = undefined;
    },
    failNext: (...answers) => void injected.push(...answers),
    expireTokens: () => validTokens.clear(),
    setCapabilities: (next) => {
      capabilities = next;
    },
  };
}
