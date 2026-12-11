// A real OpenBao dev server (`bao server -dev`) as a VaultServer, each
// connect() on a secret path of its own. Its Kubernetes auth method asks a
// TokenReview endpoint this module serves on loopback in place of a Kubernetes
// API server, accepting only the tokens this module signs, so the server must
// reach 127.0.0.1 on this host. Requests made with the root token, for setup
// and for seeding or reading a secret, are not recorded.

import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";

import type { FakeVaultRequest, VaultServer } from "./fakeVault";

// The role the policy below is attached to, and the account it binds.
const ROLE = "alcove-agency-b";
const SERVICE_ACCOUNT_NAMESPACE = "agency-b";
const SERVICE_ACCOUNT_NAME = "alcove";
const SERVICE_ACCOUNT_UID = "5b0f3c4e-7a1d-4e2b-9c6f-0d8e1a2b3c4d";
const SERVICE_ACCOUNT_AUDIENCE = "https://kubernetes.default.svc";
const POLICY = "alcove-key-store-test";
const PATH_PREFIX = "alcove/agency-b-";

/** The OpenBao server the tests reach, and what tears down their setup. */
export interface OpenBaoVault {
  connect(): VaultServer;
  close(): Promise<void>;
}

const signingKey = generateKeyPairSync("ec", {
  namedCurve: "P-256",
}).privateKey;

// A projected service account token's shape, as the kubelet writes it.
function serviceAccountToken(): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const signed = `${encode({ alg: "ES256", typ: "JWT" })}.${encode({
    iss: SERVICE_ACCOUNT_AUDIENCE,
    sub: `system:serviceaccount:${SERVICE_ACCOUNT_NAMESPACE}:${SERVICE_ACCOUNT_NAME}`,
    aud: [SERVICE_ACCOUNT_AUDIENCE],
    iat: now,
    nbf: now,
    exp: now + 3600,
    jti: randomUUID(),
    "kubernetes.io": {
      namespace: SERVICE_ACCOUNT_NAMESPACE,
      serviceaccount: { name: SERVICE_ACCOUNT_NAME, uid: SERVICE_ACCOUNT_UID },
    },
  })}`;
  const signature = sign("sha256", Buffer.from(signed), {
    key: signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${signed}.${signature}`;
}

async function serveTokenReview(
  issued: ReadonlySet<string>,
): Promise<{ server: Server; url: string; ca: string }> {
  // Imported here so a run that reaches no OpenBao server mints no certificate.
  const { requireLoopbackTlsCert } =
    await import("@alcove/testkit/loopbackTlsCert");
  const tls = requireLoopbackTlsCert();
  const server = createServer(tls, (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => {
      const spec = (
        JSON.parse(body) as { spec: { token: string; audiences?: string[] } }
      ).spec;
      const authenticated = issued.has(spec.token);
      // OpenBao 2.7.3 refuses a review that does not repeat the audiences it
      // asked about.
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          apiVersion: "authentication.k8s.io/v1",
          kind: "TokenReview",
          status: authenticated
            ? {
                authenticated,
                audiences: spec.audiences ?? [],
                user: {
                  username: `system:serviceaccount:${SERVICE_ACCOUNT_NAMESPACE}:${SERVICE_ACCOUNT_NAME}`,
                  uid: SERVICE_ACCOUNT_UID,
                },
              }
            : { authenticated },
        }),
      );
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return { server, url: `https://127.0.0.1:${port}`, ca: tls.cert };
}

/**
 * Configures the OpenBao dev server at `address` with `rootToken` and
 * returns what connects a test to it.
 */
export async function openBaoVault(
  address: string,
  rootToken: string,
): Promise<OpenBaoVault> {
  const origin = new URL(address).origin;

  async function admin(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${origin}/v1/${path}`, {
      method,
      headers: { "X-Vault-Token": rootToken },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
    };
  }

  async function adminOk(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const answer = await admin(method, path, body);
    if (answer.status >= 300)
      throw new Error(
        `OpenBao at ${origin} answered ${method} ${path} with HTTP ` +
          `${answer.status}: ${JSON.stringify(answer.body)}`,
      );
    return answer.body;
  }

  const issued = new Set<string>();
  const tokenReview = await serveTokenReview(issued);

  const auth = (await adminOk("GET", "sys/auth")) as Record<string, unknown>;
  if (!("kubernetes/" in auth))
    await adminOk("POST", "sys/auth/kubernetes", { type: "kubernetes" });
  await adminOk("POST", "auth/kubernetes/config", {
    kubernetes_host: tokenReview.url,
    kubernetes_ca_cert: tokenReview.ca,
    disable_local_ca_jwt: true,
  });
  await adminOk("PUT", `sys/policies/acl/${POLICY}`, {
    policy:
      `path "secret/data/${PATH_PREFIX}*" ` +
      '{ capabilities = ["read", "create", "update"] }',
  });
  await adminOk("POST", `auth/kubernetes/role/${ROLE}`, {
    bound_service_account_names: [SERVICE_ACCOUNT_NAME],
    bound_service_account_namespaces: [SERVICE_ACCOUNT_NAMESPACE],
    token_policies: [POLICY],
  });

  const used: string[] = [];

  function connect(): VaultServer {
    const path = `${PATH_PREFIX}${randomUUID()}`;
    used.push(path);
    const tokens = [serviceAccountToken(), serviceAccountToken()] as const;
    for (const token of tokens) issued.add(token);
    const requests: FakeVaultRequest[] = [];

    const recordingFetch = (async (input, init) => {
      const url = new URL(String(input));
      requests.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        headers: { ...((init?.headers as Record<string, string>) ?? {}) },
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : undefined,
      });
      return fetch(input, init);
    }) as typeof fetch;

    return {
      address: origin,
      path,
      serviceAccountTokens: tokens,
      fetch: recordingFetch,
      requests,
      stored: async () => {
        const answer = await admin("GET", `secret/data/${path}`);
        if (answer.status === 404) return undefined;
        const value = (
          answer.body as { data?: { data?: { key_file?: unknown } } }
        ).data?.data?.key_file;
        if (answer.status !== 200 || typeof value !== "string")
          throw new Error(
            `OpenBao at ${origin} answered a read of ${path} with HTTP ` +
              `${answer.status}: ${JSON.stringify(answer.body)}`,
          );
        return value;
      },
      seed: async (keyFile) => {
        await adminOk("POST", `secret/data/${path}`, {
          data: { key_file: keyFile },
        });
      },
      deleteCurrent: async () => {
        await adminOk("DELETE", `secret/data/${path}`);
      },
      expireTokens: async () => {
        const clientTokens = new Set(
          requests
            .map((request) => request.headers["X-Vault-Token"])
            .filter((token) => token !== undefined),
        );
        for (const token of clientTokens)
          await adminOk("POST", "auth/token/revoke", { token });
      },
    };
  }

  return {
    connect,
    close: async () => {
      for (const path of used) await admin("DELETE", `secret/metadata/${path}`);
      await new Promise<void>((resolve) =>
        tokenReview.server.close(() => resolve()),
      );
    },
  };
}
