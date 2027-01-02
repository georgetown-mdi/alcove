import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import {
  safeParseCamelized,
  safeParseCamelizedMember,
} from "@alcove/document-schema/safeParseCamelized";

// Where the CLI keeps the rotating shared secret when it is not the key file:
// the optional `key_store` block of alcove.yaml (docs/EXCHANGE_REFERENCE.md,
// key_store). It names a secrets manager and how to sign in to it; every
// credential it needs is an `@path` reference, never a value.

/** The Kubernetes service account token a pod is given by default. */
export const DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE =
  "@/var/run/secrets/kubernetes.io/serviceaccount/token";

/** The mount a Vault KV version 2 engine is enabled at by default. */
export const DEFAULT_VAULT_KV_MOUNT = "secret";

/** The mount Vault's Kubernetes auth method is enabled at by default. */
export const DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT = "kubernetes";

/** Upper bound, in UTF-16 code units, on each text field of a key store. */
export const MAX_KEY_STORE_FIELD_LENGTH = 1024;

/**
 * Signing in to Vault with the pod's Kubernetes service account token, which
 * Vault's Kubernetes auth method exchanges for a Vault token under `role`.
 */
export interface VaultKubernetesAuth {
  method: "kubernetes";
  /** The Vault role bound to the pod's service account. */
  role: string;
  /** Where the auth method is enabled; {@link DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT} when absent. */
  mount?: string;
  /**
   * An `@path` reference to the service account token;
   * {@link DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE} when absent.
   */
  serviceAccountToken?: string;
}

/**
 * The key file's contents kept in one secret of a Vault (or OpenBao) KV
 * version 2 engine, written back with check-and-set.
 */
export interface VaultKeyStoreConfig {
  backend: "vault";
  /** The server's address: an http or https url naming a host and port. */
  address: string;
  /** The KV version 2 mount; {@link DEFAULT_VAULT_KV_MOUNT} when absent. */
  mount?: string;
  /** The secret's path under the mount, such as `alcove/agency-b`. */
  path: string;
  auth: VaultKubernetesAuth;
}

/** The `key_store` block of an exchange file. */
export type KeyStoreConfig = VaultKeyStoreConfig;

/** Which secret `config` names, in words. Two configurations name the same
 * secret exactly when these words are the same, however each spells it. */
export function keyStoreLocation(
  config: Pick<KeyStoreConfig, "address" | "mount" | "path">,
): string {
  const mount = config.mount ?? DEFAULT_VAULT_KV_MOUNT;
  return `the Vault secret ${mount}/${config.path} at ${new URL(config.address).origin}`;
}

const ADDRESS_FORM =
  "an http or https url naming a host and an optional port, for example " +
  "https://vault.example.org:8200";

function vaultAddressProblem(address: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return `address is not a url; write it as ${ADDRESS_FORM}`;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return `address must be ${ADDRESS_FORM}`;
  if (parsed.username !== "" || parsed.password !== "")
    return `address names a user; write it as ${ADDRESS_FORM}`;
  if (parsed.pathname !== "/" || address.includes("?") || address.includes("#"))
    return `address has a path, query or fragment; write it as ${ADDRESS_FORM}`;
  return undefined;
}

const textField = z
  .string()
  .min(1)
  .check(maxCodeUnits(MAX_KEY_STORE_FIELD_LENGTH));

const PATH_SEGMENTS = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

// No segment is `.` or `..`, so the path names the secret it reads as and no
// other once the server resolves it.
const pathField = (name: string) =>
  textField.refine(
    (value) =>
      PATH_SEGMENTS.test(value) &&
      value.split("/").every((segment) => segment !== "." && segment !== ".."),
    {
      message:
        `${name} must be segments of letters, digits, _, . and - joined by ` +
        "/, for example alcove/agency-b",
    },
  );

const VaultKubernetesAuthSchema: z.ZodType<VaultKubernetesAuth> =
  z.strictObject({
    method: z.literal("kubernetes"),
    role: textField,
    mount: pathField("mount").optional(),
    serviceAccountToken: textField
      .refine((value) => value.startsWith("@") && value.length > 1, {
        message:
          "service_account_token must name the token's file as @path, for " +
          `example ${DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE}`,
      })
      .optional(),
  });

const VaultKeyStoreConfigSchema: z.ZodType<VaultKeyStoreConfig> =
  z.strictObject({
    backend: z.literal("vault"),
    address: textField.superRefine((value, ctx) => {
      const problem = vaultAddressProblem(value);
      if (problem !== undefined)
        ctx.addIssue({ code: "custom", message: problem });
    }),
    mount: pathField("mount").optional(),
    path: pathField("path"),
    auth: VaultKubernetesAuthSchema,
  });

/**
 * Schema for the optional `key_store` block, embedded by
 * {@link ExchangeSpecSchema}. Strict, so a misspelled setting is refused
 * rather than leaving the key in a place the operator did not name.
 * @internal
 */
export const KeyStoreConfigSchema: z.ZodType<KeyStoreConfig> =
  VaultKeyStoreConfigSchema;

/**
 * Non-throwing parse of a raw `key_store` block; snake_case keys are converted
 * before validation ({@link safeParseCamelized}).
 */
export function safeParseKeyStoreConfig(raw: unknown) {
  return safeParseCamelized(KeyStoreConfigSchema, raw);
}

/** The `keyStore` member of an exchange file alone. */
interface KeyStoreEntry {
  keyStore?: KeyStoreConfig | undefined;
}

const KeyStoreEntrySchema: z.ZodType<KeyStoreEntry> = z.object({
  keyStore: KeyStoreConfigSchema.optional(),
});

/**
 * Parse the `key_store` block out of a raw exchange file, for a reader that
 * takes that one block rather than the whole file. The block is read under
 * either spelling of its key, and a file writing both is refused, as the
 * whole-file parse does ({@link safeParseCamelizedMember}).
 */
export function safeParseKeyStoreEntry(document: Record<string, unknown>) {
  return safeParseCamelizedMember(KeyStoreEntrySchema, "keyStore", document);
}
