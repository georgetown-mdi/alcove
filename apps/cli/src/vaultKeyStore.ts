import {
  DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
  DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
  DEFAULT_VAULT_KV_MOUNT,
  InternalConsistencyError,
  KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE,
  KeyFileSchema,
  messageWithOperatorText,
  operatorSuppliedText,
  readBoundedJsonBody,
  SHARED_SECRET_REGEX,
  serializeKeyFile,
  UsageError,
  type VaultKeyStoreConfig,
} from "@alcove/core";

import {
  KeyStoreWriteConflictError,
  withoutPreviousSecret,
  withoutRelayRegistrationPending,
  withoutRotationInFlight,
  withRotationInFlight,
  type KeyFile,
} from "./keyFile";
import type { KeyStore } from "./keyStore";
import { parseSensitiveJson } from "./sensitiveFile";
import { resolveAtSignRef } from "./util/atSignRefs";

/** How long one request to Vault may take before the run stops waiting. */
export const VAULT_REQUEST_TIMEOUT_MS = 15_000;

// A key file holds one secret, one previous secret and a pruned history, well
// under this; the cap bounds what a misdirected address can make the run read.
const MAX_VAULT_ANSWER_BYTES = 256 * 1024;

// How much of Vault's own error text a message repeats.
const MAX_VAULT_REASON_LENGTH = 200;

/** The field of the Vault secret that holds the key file's JSON document. */
export const VAULT_KEY_FILE_FIELD = "key_file";

// The error Vault's KV version 2 engine answers a check-and-set write with
// when the version it names is not the secret's current one (measured against
// OpenBao 2.7.3).
const CAS_MISMATCH_TEXT = "check-and-set parameter did not match";

/** What a {@link vaultKeyStore} reaches the network and the token file with. */
export interface VaultKeyStoreDependencies {
  fetch?: typeof fetch;
  readServiceAccountToken?: (reference: string) => string;
}

type VaultAnswer = { status: number; body: unknown };

/**
 * The system error code under a failed fetch, such as
 * `UNABLE_TO_VERIFY_LEAF_SIGNATURE` for a server certificate no trusted CA
 * signed, as ` (CODE)`; empty where the cause carries none.
 */
function causeCode(err: Error): string {
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)
    ? ` (${code})`
    : "";
}

function errorsOf(body: unknown): string[] {
  if (typeof body !== "object" || body === null) return [];
  const errors = (body as Record<string, unknown>)["errors"];
  return Array.isArray(errors)
    ? errors.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function field(value: unknown, ...path: string[]): unknown {
  let node = value;
  for (const segment of path) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

/**
 * The key file's contents kept in one secret of a Vault or OpenBao KV version
 * 2 engine, as `config` names it, signed in to with the pod's Kubernetes
 * service account token. Each write is a check-and-set against the version
 * this store last read or wrote, so a write after another copy of the
 * exchange wrote the secret is refused with {@link KeyStoreWriteConflictError}.
 *
 * No message it raises repeats the service account token, the Vault token, or
 * any part of the stored key.
 */
export function vaultKeyStore(
  config: VaultKeyStoreConfig,
  dependencies: VaultKeyStoreDependencies = {},
): KeyStore {
  const fetchFn = dependencies.fetch ?? fetch;
  const readToken = dependencies.readServiceAccountToken ?? resolveAtSignRef;
  const mount = config.mount ?? DEFAULT_VAULT_KV_MOUNT;
  const authMount = config.auth.mount ?? DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT;
  const base = new URL(config.address).origin;
  const secretUrl = `${base}/v1/${mount}/data/${config.path}`;
  const location = `the Vault secret ${mount}/${config.path} at ${base}`;
  // Values a request sent that no message may repeat.
  const sent: string[] = [];
  let clientToken: string | undefined;
  // The version this store last read or wrote, and whether that read found no
  // key: a deleted secret keeps its version, and a write must name it.
  let version: number | undefined;
  let foundNone = false;

  function reasonOf(answer: VaultAnswer): string {
    const text = errorsOf(answer.body)
      .join("; ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_VAULT_REASON_LENGTH);
    const repeatsSent = sent.some((value) => text.includes(value));
    return text === "" || repeatsSent
      ? `Vault answered HTTP ${answer.status}`
      : `Vault answered HTTP ${answer.status}: ${text}`;
  }

  async function request(
    url: string,
    init: { method: "GET" | "POST"; body?: unknown; token?: string },
  ): Promise<VaultAnswer> {
    const headers: Record<string, string> = {};
    if (init.token !== undefined) headers["X-Vault-Token"] = init.token;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    const signal = AbortSignal.timeout(VAULT_REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: init.method,
        headers,
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        signal,
        redirect: "error",
      });
    } catch (err) {
      const why = signal.aborted
        ? `no answer within ${VAULT_REQUEST_TIMEOUT_MS / 1000} seconds`
        : err instanceof Error
          ? `${err.message}${causeCode(err)}`
          : String(err);
      throw new Error(`could not reach Vault at ${base}: ${why}`);
    }
    const read = await readBoundedJsonBody(response, MAX_VAULT_ANSWER_BYTES, {
      signal,
    });
    return {
      status: response.status,
      body: read.kind === "parsed" ? read.value : undefined,
    };
  }

  async function signIn(): Promise<string> {
    if (clientToken !== undefined) return clientToken;
    const reference =
      config.auth.serviceAccountToken ??
      DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE;
    const jwt = readToken(reference);
    sent.push(jwt);
    const answer = await request(`${base}/v1/auth/${authMount}/login`, {
      method: "POST",
      body: { role: config.auth.role, jwt },
    });
    const token = field(answer.body, "auth", "client_token");
    if (answer.status !== 200 || typeof token !== "string" || token === "")
      throw new UsageError(
        `Vault at ${base} refused the sign-in for role ${config.auth.role} ` +
          `at auth/${authMount} (${reasonOf(answer)}). Check that the role ` +
          "is bound to this pod's service account.",
      );
    sent.push(token);
    clientToken = token;
    return token;
  }

  async function load(): Promise<KeyFile | undefined> {
    const answer = await request(secretUrl, {
      method: "GET",
      token: await signIn(),
    });
    const storedVersion = field(answer.body, "data", "metadata", "version");
    if (answer.status === 404) {
      version = typeof storedVersion === "number" ? storedVersion : 0;
      foundNone = true;
      return undefined;
    }
    if (answer.status !== 200)
      throw new UsageError(
        `could not read ${location} (${reasonOf(answer)}). Check the ` +
          "address, mount and path, and that the policy grants read on it.",
      );
    const document = field(answer.body, "data", "data", VAULT_KEY_FILE_FIELD);
    if (typeof document !== "string" || typeof storedVersion !== "number")
      throw new UsageError(
        `${location} holds no ${VAULT_KEY_FILE_FIELD} field. Store the key ` +
          `file's contents in it, as ${VAULT_KEY_FILE_FIELD}=@.alcove.key.`,
      );
    const raw = parseSensitiveJson(
      document,
      messageWithOperatorText`key file stored in ${operatorSuppliedText(location)}`,
    );
    const parsed = KeyFileSchema.safeParse(raw);
    // Zod's issue text names the field and its rule, never the value.
    if (!parsed.success)
      throw new UsageError(
        `the key file stored in ${location} is malformed: ` +
          parsed.error.issues.map((issue) => issue.message).join("; "),
      );
    const keyFile = parsed.data;
    version = storedVersion;
    foundNone = false;
    return keyFile;
  }

  async function save(
    data: KeyFile,
    options: { exclusive?: boolean } = {},
  ): Promise<void> {
    if (!SHARED_SECRET_REGEX.test(data.sharedSecret))
      throw new UsageError(
        "saveKeyFile: " + KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE,
      );
    const exclusiveVersion = foundNone ? version : 0;
    const cas = options.exclusive === true ? exclusiveVersion : version;
    if (cas === undefined)
      throw new InternalConsistencyError(
        "vaultKeyStore: a write before any read has no version to check",
      );
    const document = serializeKeyFile(data);
    sent.push(document, data.sharedSecret);
    if (data.previousSharedSecret !== undefined)
      sent.push(data.previousSharedSecret);
    const answer = await request(secretUrl, {
      method: "POST",
      token: await signIn(),
      body: { options: { cas }, data: { [VAULT_KEY_FILE_FIELD]: document } },
    });
    const written = field(answer.body, "data", "version");
    if (answer.status === 200 && typeof written === "number") {
      version = written;
      foundNone = false;
      return;
    }
    if (errorsOf(answer.body).some((text) => text.includes(CAS_MISMATCH_TEXT)))
      throw new KeyStoreWriteConflictError(
        options.exclusive === true
          ? `${location} already holds a key`
          : `${location} changed after this run read it (version ${cas}), ` +
              "so another copy of this exchange may be running",
      );
    throw new Error(`could not write ${location} (${reasonOf(answer)})`);
  }

  async function update(
    edit: (current: KeyFile | undefined) => KeyFile | undefined,
  ): Promise<void> {
    const next = edit(await load());
    if (next !== undefined) await save(next);
  }

  return {
    kind: "vault",
    location,
    load: () => load(),
    save,
    markRotationInFlight: (sharedSecret, now) =>
      update((current) => withRotationInFlight(current, sharedSecret, now)),
    clearRotationInFlight: (sharedSecret) =>
      update((current) => withoutRotationInFlight(current, sharedSecret)),
    dropPreviousSecret: (sharedSecret) =>
      update((current) => withoutPreviousSecret(current, sharedSecret)),
    clearRelayRegistrationPending: (sharedSecret) =>
      update((current) =>
        withoutRelayRegistrationPending(current, sharedSecret),
      ),
  };
}
