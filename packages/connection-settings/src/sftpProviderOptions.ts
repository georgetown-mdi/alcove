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

/** Each kind of algorithm `algorithms` takes, with names to show in the refusal
 * of a value that is not a list. */
const ALGORITHM_KIND_EXAMPLES: ReadonlyMap<string, string> = new Map([
  ["cipher", "aes256-gcm@openssh.com, aes256-ctr"],
  ["hmac", "hmac-sha2-256, hmac-sha2-512"],
  ["kex", "ecdh-sha2-nistp256, ecdh-sha2-nistp384"],
  ["compress", "none, zlib@openssh.com"],
]);

/**
 * The `algorithms` sub-categories `providerOptions` may tune. `serverHostKey` is
 * excluded: it is a host-key-trust decision.
 */
export const SFTP_ALGORITHMS_ALLOWED_SUBKEYS: ReadonlySet<string> = new Set(
  ALGORITHM_KIND_EXAMPLES.keys(),
);

/** The keys of the map that changes ssh2's default algorithms of one kind. */
const ALGORITHM_CHANGES = ["append", "prepend", "remove"];

function algorithmKinds(
  providerOptions: Record<string, unknown>,
): Array<[string, unknown]> {
  const { algorithms } = providerOptions;
  return Object.entries(isMap(algorithms) ? algorithms : {});
}

/** The refusal of each option of `providerOptions`, and of each kind under
 * `algorithms`, whose value is not of the type it takes. None repeats the
 * value. */
export function mistypedSftpProviderOptions(
  providerOptions: Record<string, unknown> = {},
): string[] {
  return [
    ...Object.entries(providerOptions).flatMap(([key, value]) => {
      const option = SFTP_PROVIDER_OPTIONS_ALLOWLIST.get(key);
      return option === undefined || option.takes(value)
        ? []
        : [option.refusal];
    }),
    ...algorithmKinds(providerOptions).flatMap(([kind, value]) => {
      const names = ALGORITHM_KIND_EXAMPLES.get(kind);
      return names === undefined || Array.isArray(value) || isMap(value)
        ? []
        : [
            `${kind} under algorithms is not a list. Write the algorithm ` +
              `names in square brackets, for example ${kind}: [${names}].`,
          ];
    }),
  ];
}

/** The kinds under `algorithms` whose value is an empty list, or a map with none
 * of `append`, `prepend` and `remove`: ssh2's default algorithms of that kind
 * stay as they are. The value under one of the three is not checked. */
export function unrestrictedSftpAlgorithmKinds(
  providerOptions: Record<string, unknown> = {},
): string[] {
  return algorithmKinds(providerOptions)
    .filter(
      ([kind, value]) =>
        SFTP_ALGORITHMS_ALLOWED_SUBKEYS.has(kind) &&
        (Array.isArray(value)
          ? value.length === 0
          : isMap(value) &&
            !ALGORITHM_CHANGES.some((change) => Object.hasOwn(value, change))),
    )
    .map(([kind]) => kind);
}

/** The keys of `providerOptions`, each as its path from there, that an SFTP
 * connection drops. */
export function unusedSftpProviderOptions(
  providerOptions: Record<string, unknown> = {},
): string[][] {
  return [
    ...Object.keys(providerOptions)
      .filter((key) => !SFTP_PROVIDER_OPTIONS_ALLOWLIST.has(key))
      .map((key) => [key]),
    ...algorithmKinds(providerOptions)
      .filter(([kind]) => !SFTP_ALGORITHMS_ALLOWED_SUBKEYS.has(kind))
      .map(([kind]) => ["algorithms", kind]),
  ];
}
