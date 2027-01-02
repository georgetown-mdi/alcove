import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { classifyFailure } from "@alcove/connection/failureClass";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { describeYamlSyntaxPosition } from "@alcove/document-schema/sensitiveFile";
import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";

import {
  describeConfigSchemaError,
  parseConfigDocument,
  readConfigDocument,
  type ConfigDocumentFailure,
} from "./configDocument.ts";
import { errnoClause, withOwnPathMarked } from "./ownPathError.ts";
import { pathForSystem } from "./realPath.ts";
import { foldersNotSetRefusal } from "./sharedFolderSettings.ts";

/** What {@link readConfigAsWritten} returns. */
export interface ConfigAsWritten {
  /** The document as the file writes it, less {@link injectedAuth}. */
  document: unknown;
  spec: ExchangeSpec;
  /**
   * The settings of the top-level `authentication` block a run ignores in
   * the file, the shared secret and its expiry, each once by its snake_case
   * key, in the order the file states them, with the key and the value as
   * written. A run reads neither spelling, so a file stating both spellings
   * of one setting lists the first.
   */
  injectedAuth: Array<{ key: string; written: string; value: unknown }>;
}

// The authentication fields whose values come only from the key store, in each
// spelling the file may write them before `camelizeKeys` runs.
const INJECTED_AUTH_FORMS: ReadonlySet<string> = new Set([
  "shared_secret",
  "sharedSecret",
  "expires",
]);

/**
 * Remove the {@link INJECTED_AUTH_FORMS} fields from the top-level
 * `authentication` block of `document`, a configuration as its YAML parses,
 * in place, and return them as {@link ConfigAsWritten.injectedAuth}. Every
 * other field is left for the schema to take or refuse, the same names
 * included where a YAML alias repeats the block at another setting.
 */
export function takeInjectedAuth(
  document: unknown,
): ConfigAsWritten["injectedAuth"] {
  const block = (document as Record<string, unknown> | null)?.[
    "authentication"
  ];
  if (typeof block !== "object" || block === null) return [];
  const rawAuth = { ...(block as Record<string, unknown>) };
  const injectedAuth: ConfigAsWritten["injectedAuth"] = [];
  for (const key of Object.keys(rawAuth)) {
    if (!INJECTED_AUTH_FORMS.has(key)) continue;
    const name = snakeizeKey(key);
    if (!injectedAuth.some((found) => found.key === name))
      injectedAuth.push({ key: name, written: key, value: rawAuth[key] });
    delete rawAuth[key];
  }
  if (injectedAuth.length > 0)
    (document as Record<string, unknown>)["authentication"] = rawAuth;
  return injectedAuth;
}

/** The refusal for a configuration that fails exchange-spec validation. */
export function invalidExchangeSpecError(
  configFile: string,
  err: unknown,
): OperatorConfigError {
  const message = messageWithOperatorText`config file ${operatorSuppliedText(
    configFile,
  )} is not a valid exchange spec: ${describeConfigSchemaError(err)}`;
  return keepOperatorSuppliedText(
    new OperatorConfigError(message.text),
    message,
  );
}

/**
 * The refusal for a configuration `readConfigDocument` could not read or
 * parse: an {@link OperatorConfigError} (exit 64), since the file is the
 * operator's own and nothing has touched a transport. A missing file names the
 * commands that write one and keeps `code: "ENOENT"`.
 */
export function configReadRefusal(
  configFile: string,
  failure: ConfigDocumentFailure,
): OperatorConfigError {
  switch (failure.reason) {
    case "missing": {
      const message = messageWithOperatorText`config file ${operatorSuppliedText(
        pathForSystem(configFile),
      )} does not exist. If your partner sent you an invitation, run 'alcove accept'; to invite your partner, run 'alcove invite'. If the file is elsewhere, name it with --config-file.`;
      return Object.assign(
        keepOperatorSuppliedText(
          new OperatorConfigError(message.text),
          message,
        ),
        { code: "ENOENT" },
      );
    }
    case "unreadable": {
      const message = messageWithOperatorText`config file ${operatorSuppliedText(
        configFile,
      )} could not be read${errnoClause(failure)}`;
      return keepOperatorSuppliedText(
        new OperatorConfigError(message.text),
        message,
      );
    }
    case "unparseable": {
      const { position } = failure.error;
      const at =
        position === undefined
          ? ""
          : `: ${describeYamlSyntaxPosition(position)}`;
      const message = messageWithOperatorText`config file ${operatorSuppliedText(
        configFile,
      )} could not be parsed as YAML${at}`;
      return keepOperatorSuppliedText(
        new OperatorConfigError(message.text),
        message,
      );
    }
  }
}

/** `err`, a failure to load `configFile`, as the usage error it is raised as;
 * an internal fault and a usage error are returned as they are. */
export function configLoadFailure(err: unknown, configFile: string): unknown {
  const failureClass = classifyFailure(err);
  if (failureClass === "usage-error" || failureClass === "internal-fault")
    return err;
  const message = messageWithOperatorText`config file ${operatorSuppliedText(
    configFile,
  )} could not be loaded`;
  return keepOperatorSuppliedText(
    new UsageError(message.text, { cause: withOwnPathMarked(err) }),
    message,
  );
}

/** How {@link readConfigAsWritten} reads a configuration. */
export interface ReadConfigAsWrittenOptions {
  /** The file's text, where the caller has read it. `configFile` then only
   * names the file in a refusal. */
  source?: string;
  /** Defaults to `parseExchangeSpec`, which takes a setting no run can use. */
  parse?: (raw: unknown) => ExchangeSpec;
  /** Called with {@link ConfigAsWritten.injectedAuth} before the rest of the
   * file is validated. */
  onInjectedAuth?: (injectedAuth: ConfigAsWritten["injectedAuth"]) => void;
}

/**
 * The configuration at `configFile` read and validated as `alcove exchange`
 * reads it, without the key, the `@path` references, or the placeholder
 * refusal.
 *
 * @throws {OperatorConfigError} where the file is missing, cannot be read or
 *   parsed, or is not a valid configuration, naming the file and the cause.
 */
export function readConfigAsWritten(
  configFile: string,
  {
    source,
    parse = parseExchangeSpec,
    onInjectedAuth,
  }: ReadConfigAsWrittenOptions = {},
): ConfigAsWritten {
  const refusal = (failure: ConfigDocumentFailure) =>
    configReadRefusal(configFile, failure);
  try {
    const document =
      source === undefined
        ? readConfigDocument(configFile, { whenMissing: "refuse", refusal })
        : parseConfigDocument(configFile, source, refusal);
    const injectedAuth = takeInjectedAuth(document);
    onInjectedAuth?.(injectedAuth);
    let spec: ExchangeSpec;
    try {
      spec = parse(document);
    } catch (err) {
      // Well-formed YAML that fails schema validation is still invalid caller
      // configuration (exit 64), not a transport failure.
      throw (
        foldersNotSetRefusal(configFile, document, err) ??
        invalidExchangeSpecError(configFile, err)
      );
    }
    return { document, spec, injectedAuth };
  } catch (err) {
    throw configLoadFailure(err, configFile);
  }
}
