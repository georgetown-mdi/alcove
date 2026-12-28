import { ZodError } from "zod";
import { SHARED_SECRET_REGEX } from "@alcove/connection-settings/connection";
import {
  KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE,
  serializeKeyFile,
} from "@alcove/core/config/keyFile";
import {
  DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
  DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
  DEFAULT_VAULT_KV_MOUNT,
  keyStoreLocation,
  type VaultKeyStoreConfig,
} from "@alcove/core/config/keyStore";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  KEY_FORMAT_NEWER_FACT,
  KEY_MALFORMED_FACT,
} from "@alcove/failure-causes/checkProblem";
import { readBoundedJsonBody } from "@alcove/untrusted-text/boundedJsonBody";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { resolveKeyStorePaths } from "@alcove/party-files/configFilePaths";

import {
  invitationKeyRefusalError,
  readKeyDocument,
  withoutPreviousSecret,
  withoutRelayRegistrationPending,
  withoutRotationInFlight,
  withRotationInFlight,
  type KeyFile,
} from "./keyFile";
import type { KeyStore } from "./keyStore";
import {
  KeyStoreWriteConflictError,
  markKeyStoreFailure,
  vaultRunSteps,
  type KeyStoreFailureCause,
} from "./keyStoreWords";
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

// OpenBao 2.7.3 answers a read or write made with an expired or revoked
// token HTTP 403, as it answers one its policy denies, so a 403 on a token
// signed in earlier is retried once on a new sign-in.
const TOKEN_REFUSED_STATUS = 403;

export const SERVICE_ACCOUNT_TOKEN_SETTING =
  "key_store.auth.service_account_token";

/**
 * The `@path` reference to the service account token a run signing in under
 * `auth` reads: the one the configuration writes, else the pod's default
 * (`byDefault`).
 */
export function serviceAccountTokenReference(
  auth: VaultKeyStoreConfig["auth"],
): { reference: string; byDefault: boolean } {
  return auth.serviceAccountToken === undefined
    ? { reference: DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE, byDefault: true }
    : { reference: auth.serviceAccountToken, byDefault: false };
}

/**
 * The {@link vaultKeyStore} the `key_store` block of the configuration file
 * `configFile` names, its token reference resolved against the file's folder
 * and named in a refusal as the file writes it.
 */
export function configFileVaultKeyStore(
  keyStore: VaultKeyStoreConfig,
  configFile: string,
): VaultKeyStore {
  const asWritten = keyStore.auth.serviceAccountToken;
  return vaultKeyStore(resolveKeyStorePaths(keyStore, configFile), {
    readServiceAccountToken: (reference) =>
      resolveAtSignRef(reference, SERVICE_ACCOUNT_TOKEN_SETTING, asWritten),
  });
}

/** What a {@link vaultKeyStore} reaches the network and the token file with. */
export interface VaultKeyStoreDependencies {
  fetch?: typeof fetch;
  readServiceAccountToken?: (reference: string) => string;
}

/**
 * A {@link KeyStore} kept in Vault, with the steps `alcove doctor key-store`
 * takes one at a time. {@link KeyStore.load} is its read.
 */
export interface VaultKeyStore extends KeyStore {
  readonly kind: "vault";
  /**
   * The path a Vault policy names to grant access to the secret, such as
   * `secret/data/alcove/agency-b`.
   */
  readonly policyPath: string;
  /** Sign in as a run signs in. */
  signIn(): Promise<void>;
  /**
   * The capabilities Vault's `sys/capabilities-self` states this store's
   * token has on {@link policyPath}, such as `read` and `update`.
   */
  secretCapabilities(): Promise<readonly string[]>;
}

type VaultAnswer = { status: number; body: unknown };

/** What one read of the secret found, and the version it found it at. */
type SecretRead = { keyFile: KeyFile | undefined; version: number };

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

// The codes Node's fetch reports for a server certificate no trusted CA
// signed, measured against a local https server: a self-signed certificate, a
// leaf of an untrusted CA, and a chain ending in that CA's own certificate. A
// hostname mismatch or an expired certificate has other codes and is not a
// trust failure.
const CERTIFICATE_TRUST_CODES: ReadonlySet<unknown> = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
]);

function isCertificateTrustFailure(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  return CERTIFICATE_TRUST_CODES.has(
    (cause as { code?: unknown } | undefined)?.code,
  );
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
 * The refusal of the key stored in the secret at `location`, in the words used
 * of a key file, from `refused`, the read of it that failed. It states nothing
 * read from the secret, and holds no cause.
 */
function storedKeyError(
  location: string,
  refused: Exclude<ReturnType<typeof readKeyDocument>, { keyFile: KeyFile }>,
): UsageError {
  if (refused.problem === "newer")
    return vaultFailure(
      UsageError,
      "stored-key-newer",
      `the key stored in ${location} ${KEY_FORMAT_NEWER_FACT}`,
    );
  return refused.failure instanceof ZodError
    ? vaultFailure(
        UsageError,
        "stored-key-malformed",
        `the key stored in ${location} ${KEY_MALFORMED_FACT}`,
      )
    : vaultFailure(
        UsageError,
        "stored-key-not-json",
        `the ${VAULT_KEY_FILE_FIELD} field of ${location} is not JSON`,
      );
}

/** A failure of `cause`: what `happened`, then a run's steps for that cause. */
function vaultFailure<E extends Error>(
  make: new (message: string) => E,
  cause: KeyStoreFailureCause,
  happened: string,
): E {
  return markKeyStoreFailure(
    new make(`${happened}. ${vaultRunSteps(cause)}`),
    cause,
    happened,
  );
}

/**
 * The key file's contents kept in one secret of a Vault or OpenBao KV version
 * 2 engine, as `config` names it, signed in to with the pod's Kubernetes
 * service account token, and signed in to again when Vault refuses a token
 * that has expired. Each write is a check-and-set against the version
 * {@link KeyStore.open} found or this store's last write made, so a write
 * after another copy of the exchange wrote the secret is refused with
 * {@link KeyStoreWriteConflictError}, as is an edit of a secret other than
 * the run's.
 *
 * No message it raises repeats the service account token, the Vault token, or
 * any part of the stored key.
 */
export function vaultKeyStore(
  config: VaultKeyStoreConfig,
  dependencies: VaultKeyStoreDependencies = {},
): VaultKeyStore {
  const fetchFn = dependencies.fetch ?? fetch;
  const readToken = dependencies.readServiceAccountToken ?? resolveAtSignRef;
  const mount = config.mount ?? DEFAULT_VAULT_KV_MOUNT;
  const authMount = config.auth.mount ?? DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT;
  const base = new URL(config.address).origin;
  const policyPath = `${mount}/data/${config.path}`;
  const secretUrl = `${base}/v1/${policyPath}`;
  const location = keyStoreLocation(config);
  // Values a request sent that no message may repeat.
  const sent: string[] = [];
  let clientToken: string | undefined;
  // The version the run's opening read found or its last write made, and
  // whether that read found no key: a deleted secret keeps its version, and a
  // write must name it. Any other read leaves both alone, so a write after
  // another copy's write is refused.
  let version: number | undefined;
  let foundNone = false;
  let opened: { keyFile: KeyFile | undefined } | undefined;

  function reasonOf(answer: VaultAnswer): string {
    const text = errorsOf(answer.body).join("; ").replace(/\s+/g, " ").trim();
    const repeatsSent = sent.some((value) => text.includes(value));
    return text === "" || repeatsSent
      ? `Vault answered HTTP ${answer.status}`
      : `Vault answered HTTP ${answer.status}: ${text.slice(0, MAX_VAULT_REASON_LENGTH)}`;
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
      throw vaultFailure(
        Error,
        !signal.aborted && isCertificateTrustFailure(err)
          ? "untrusted-certificate"
          : "unreachable",
        `could not reach Vault at ${base}: ${why}`,
      );
    }
    const read = await readBoundedJsonBody(response, MAX_VAULT_ANSWER_BYTES, {
      signal,
    });
    return {
      status: response.status,
      body: read.kind === "parsed" ? read.value : undefined,
    };
  }

  // Reads the service account token file on every sign-in: the kubelet
  // replaces the token before it expires.
  async function signIn(): Promise<string> {
    if (clientToken !== undefined) return clientToken;
    const { reference } = serviceAccountTokenReference(config.auth);
    const jwt = readToken(reference);
    sent.push(jwt);
    const answer = await request(`${base}/v1/auth/${authMount}/login`, {
      method: "POST",
      body: { role: config.auth.role, jwt },
    });
    const token = field(answer.body, "auth", "client_token");
    if (answer.status !== 200 || typeof token !== "string" || token === "")
      throw vaultFailure(
        UsageError,
        "sign-in",
        `Vault at ${base} refused the sign-in for role ${config.auth.role} ` +
          `at auth/${authMount} (${reasonOf(answer)})`,
      );
    sent.push(token);
    clientToken = token;
    return token;
  }

  async function signedRequest(
    init: { method: "GET" | "POST"; body?: unknown },
    url = secretUrl,
  ): Promise<VaultAnswer> {
    const signedInEarlier = clientToken !== undefined;
    const answer = await request(url, { ...init, token: await signIn() });
    if (answer.status !== TOKEN_REFUSED_STATUS || !signedInEarlier)
      return answer;
    clientToken = undefined;
    return request(url, { ...init, token: await signIn() });
  }

  // Asks Vault what the token may do on the path a write goes to; writes
  // nothing.
  async function secretCapabilities(): Promise<readonly string[]> {
    const answer = await signedRequest(
      { method: "POST", body: { paths: [policyPath] } },
      `${base}/v1/sys/capabilities-self`,
    );
    if (answer.status !== 200)
      throw vaultFailure(
        UsageError,
        answer.status === 403 ? "policy" : "other",
        `Vault at ${base} did not state what this run may do on ` +
          `${policyPath} (${reasonOf(answer)})`,
      );
    const listed =
      field(answer.body, "data", policyPath) ?? field(answer.body, policyPath);
    if (
      !Array.isArray(listed) ||
      !listed.every((entry): entry is string => typeof entry === "string")
    )
      throw vaultFailure(
        UsageError,
        "other",
        `Vault at ${base} answered with no capabilities for ${policyPath}`,
      );
    return listed;
  }

  async function read(): Promise<SecretRead> {
    const answer = await signedRequest({ method: "GET" });
    const storedVersion = field(answer.body, "data", "metadata", "version");
    if (answer.status === 404)
      return {
        keyFile: undefined,
        version: typeof storedVersion === "number" ? storedVersion : 0,
      };
    if (answer.status !== 200)
      throw vaultFailure(
        UsageError,
        answer.status === 403 ? "policy" : "other",
        `could not read ${location} (${reasonOf(answer)})`,
      );
    const document = field(answer.body, "data", "data", VAULT_KEY_FILE_FIELD);
    if (typeof document !== "string" || typeof storedVersion !== "number") {
      const happened = `${location} holds no ${VAULT_KEY_FILE_FIELD} field`;
      throw markKeyStoreFailure(
        new UsageError(
          `${happened}. Store the key file's contents in it, as ` +
            `${VAULT_KEY_FILE_FIELD}=@.alcove.key.`,
        ),
        "stored-contents",
        happened,
      );
    }
    const stored = readKeyDocument(
      document,
      messageWithOperatorText`key stored in ${operatorSuppliedText(location)}`,
    );
    if (!("keyFile" in stored)) throw storedKeyError(location, stored);
    return { keyFile: stored.keyFile, version: storedVersion };
  }

  async function save(
    data: KeyFile,
    options: { exclusive?: boolean } = {},
  ): Promise<void> {
    if (!SHARED_SECRET_REGEX.test(data.sharedSecret))
      throw new UsageError(KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE);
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
    const answer = await signedRequest({
      method: "POST",
      body: { options: { cas }, data: { [VAULT_KEY_FILE_FIELD]: document } },
    });
    const written = field(answer.body, "data", "version");
    if (answer.status === 200 && typeof written === "number") {
      version = written;
      foundNone = false;
      return;
    }
    if (errorsOf(answer.body).some((text) => text.includes(CAS_MISMATCH_TEXT)))
      throw options.exclusive === true
        ? new KeyStoreWriteConflictError(`${location} already holds a key`)
        : vaultFailure(
            KeyStoreWriteConflictError,
            "conflict",
            `${location} changed after this run read it (version ${cas}), ` +
              "so another copy of this exchange may be running",
          );
    throw vaultFailure(
      Error,
      answer.status === 403 ? "policy" : "other",
      `could not write ${location} (${reasonOf(answer)})`,
    );
  }

  // An edit writes over the secret the run holds and nothing else.
  async function update(
    sharedSecret: string,
    edit: (current: KeyFile) => KeyFile | undefined,
  ): Promise<void> {
    const { keyFile } = await read();
    if (keyFile?.sharedSecret !== sharedSecret)
      throw vaultFailure(
        KeyStoreWriteConflictError,
        "conflict",
        `${location} no longer holds the shared secret this run read, so ` +
          "another copy of this exchange may be running",
      );
    const next = edit(keyFile);
    if (next !== undefined) await save(next);
  }

  const store: VaultKeyStore = {
    kind: "vault",
    location,
    policyPath,
    signIn: async () => void (await signIn()),
    secretCapabilities,
    open: async () => {
      const found = await read();
      version = found.version;
      foundNone = found.keyFile === undefined;
      opened = { keyFile: found.keyFile };
    },
    startingContents: () => {
      if (opened === undefined)
        throw new InternalConsistencyError(
          "vaultKeyStore: the starting contents were read before open",
        );
      return opened.keyFile;
    },
    load: async () => (await read()).keyFile,
    holdsKey: async () => (await read()).keyFile !== undefined,
    save,
    saveInvited: async (data) => {
      try {
        await save(data, { exclusive: true });
      } catch (err) {
        if (err instanceof KeyStoreWriteConflictError)
          throw invitationKeyRefusalError(store, "saved-since-check");
        throw err;
      }
    },
    preflight: () => store,
    markRotationInFlight: (sharedSecret, now) =>
      update(sharedSecret, (current) =>
        withRotationInFlight(current, sharedSecret, now),
      ),
    clearRotationInFlight: (sharedSecret) =>
      update(sharedSecret, (current) =>
        withoutRotationInFlight(current, sharedSecret),
      ),
    dropPreviousSecret: (sharedSecret) =>
      update(sharedSecret, (current) =>
        withoutPreviousSecret(current, sharedSecret),
      ),
    clearRelayRegistrationPending: (sharedSecret) =>
      update(sharedSecret, (current) =>
        withoutRelayRegistrationPending(current, sharedSecret),
      ),
  };
  return store;
}
