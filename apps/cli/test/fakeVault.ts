// An in-memory stand-in for the parts of a Vault or OpenBao server the CLI's
// key store calls: Kubernetes sign-in and one KV version 2 secret. Its answers
// copy what a real OpenBao 2.7.3 dev server returned for the same requests: a
// missing secret is a 404, a deleted one a 404 stating its latest version, and
// a check-and-set naming a version other than the current one is a 400 with
// the engine's own error text.

/** One request the fake server answered. */
export interface FakeVaultRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

/** What a test sets on, and reads off, a {@link fakeVault}. */
export interface FakeVault {
  fetch: typeof fetch;
  requests: FakeVaultRequest[];
  /** The current `key_file` field, or `undefined` where none is stored. */
  stored(): string | undefined;
  /** Store `keyFile` as a new version, as an operator seeding the secret. */
  seed(keyFile: string): void;
  /** Delete the current version; the next write names its number. */
  deleteCurrent(): void;
  /** Answer the next requests with these instead of the server's own. */
  failNext(...answers: Array<{ status: number; body: unknown }>): void;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** A fake server holding one secret at `secretPath`, signing in `role`. */
export function fakeVault(
  options: {
    secretPath?: string;
    role?: string;
    clientToken?: string;
  } = {},
): FakeVault {
  const secretPath = options.secretPath ?? "/v1/secret/data/alcove/agency-b";
  const role = options.role ?? "alcove-agency-b";
  const clientToken = options.clientToken ?? "fake-vault-client-token";
  const versions: Array<string | undefined> = [];
  const requests: FakeVaultRequest[] = [];
  const injected: Array<{ status: number; body: unknown }> = [];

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

    if (url.pathname === "/v1/auth/kubernetes/login") {
      if (body?.role !== role || typeof body?.jwt !== "string")
        return json(400, { errors: [`invalid role name "${body?.role}"`] });
      return json(200, { auth: { client_token: clientToken } });
    }
    if (headers["X-Vault-Token"] !== clientToken)
      return json(403, { errors: ["permission denied"] });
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
          data: { key_file: value },
          metadata: { version: versions.length },
        },
      });
    }
    const cas = body?.options?.cas;
    if (typeof cas === "number" && cas !== versions.length)
      return json(400, {
        errors: ["check-and-set parameter did not match the current version"],
      });
    versions.push(body?.data?.key_file);
    return json(200, { data: { version: versions.length } });
  }

  return {
    fetch: answer as typeof fetch,
    requests,
    stored: current,
    seed: (keyFile) => void versions.push(keyFile),
    deleteCurrent: () => {
      versions[versions.length - 1] = undefined;
    },
    failNext: (...answers) => void injected.push(...answers),
  };
}
