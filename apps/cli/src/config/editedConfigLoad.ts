import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { takeInjectedAuth } from "@alcove/party-files/configAsWritten";
import { configFileLabel } from "@alcove/party-files/configInPlaceEdit";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { parseSensitiveYaml } from "../sensitiveFile";

/**
 * `serialized`, the configuration at `configPath` as an edit leaves it, as
 * `alcove exchange` loads it.
 *
 * @throws where it would not load.
 */
export function loadEditedConfig(
  configPath: string,
  serialized: string,
): ExchangeSpec {
  const document = parseSensitiveYaml(serialized, configFileLabel(configPath));
  takeInjectedAuth(document);
  return parseExchangeSpec(document);
}

/**
 * Why `serialized`, the configuration at `configPath` as an edit leaves it,
 * would not load as `alcove exchange` loads it, or undefined where it would.
 */
export function editedConfigLoadError(
  configPath: string,
  serialized: string,
): unknown {
  try {
    loadEditedConfig(configPath, serialized);
    return undefined;
  } catch (err) {
    return err;
  }
}
