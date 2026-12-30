/**
 * The keys of `connection.provider_options` an SFTP connection uses, and what
 * is wrong with a map of them (docs/EXCHANGE_REFERENCE.md,
 * `connection.provider_options`).
 */

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `ssh2-sftp-client` options `connection.providerOptions` may set for SFTP,
 * each with the type it takes and the refusal of any other; every other key is
 * dropped. An allowlist because ssh2's sensitive options (`sock`,
 * `authHandler`, `agent`) are many and grow. `algorithms` is filtered by
 * {@link SFTP_ALGORITHMS_ALLOWED_SUBKEYS}.
 */
export const SFTP_PROVIDER_OPTIONS_ALLOWLIST: ReadonlyMap<
  string,
  { takes: (value: unknown) => boolean; refusal: string }
> = new Map([
  [
    "keepaliveInterval",
    {
      takes: (value: unknown) => typeof value === "number",
      refusal:
        "keepaliveInterval is not a number. Write the milliseconds between " +
        "keepalives, for example 10000.",
    },
  ],
  [
    "keepaliveCountMax",
    {
      takes: (value: unknown) => typeof value === "number",
      refusal:
        "keepaliveCountMax is not a number. Write how many keepalives may go " +
        "unanswered, for example 3.",
    },
  ],
  [
    "strictVendor",
    {
      takes: (value: unknown) => typeof value === "boolean",
      refusal: "strictVendor is not true or false. Write one of the two.",
    },
  ],
  [
    "algorithms",
    {
      takes: isMap,
      refusal:
        "algorithms does not name the kinds of algorithm it sets. Write each " +
        "kind under it, for example cipher, with a list of algorithm names.",
    },
  ],
]);

/**
 * The `algorithms` sub-categories `providerOptions` may tune. `serverHostKey` is
 * excluded: it is a host-key-trust decision.
 */
export const SFTP_ALGORITHMS_ALLOWED_SUBKEYS: ReadonlySet<string> = new Set([
  "cipher",
  "hmac",
  "kex",
  "compress",
]);

/** The refusal of each option of `providerOptions` whose value is not of the
 * type it takes. None repeats the value. */
export function mistypedSftpProviderOptions(
  providerOptions: Record<string, unknown> = {},
): string[] {
  return Object.entries(providerOptions).flatMap(([key, value]) => {
    const option = SFTP_PROVIDER_OPTIONS_ALLOWLIST.get(key);
    return option === undefined || option.takes(value) ? [] : [option.refusal];
  });
}

/** The keys of `providerOptions`, each as its path from there, that an SFTP
 * connection drops. */
export function unusedSftpProviderOptions(
  providerOptions: Record<string, unknown> = {},
): string[][] {
  const { algorithms } = providerOptions;
  return [
    ...Object.keys(providerOptions)
      .filter((key) => !SFTP_PROVIDER_OPTIONS_ALLOWLIST.has(key))
      .map((key) => [key]),
    ...Object.keys(isMap(algorithms) ? algorithms : {})
      .filter((key) => !SFTP_ALGORITHMS_ALLOWED_SUBKEYS.has(key))
      .map((key) => ["algorithms", key]),
  ];
}
