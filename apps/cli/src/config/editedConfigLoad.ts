import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { takeInjectedAuth } from "@alcove/party-files/configAsWritten";
import { configFileLabel } from "@alcove/party-files/configInPlaceEdit";

import { parseSensitiveYaml } from "../sensitiveFile";

/**
 * Why `serialized`, the configuration at `configPath` as an edit leaves it,
 * would not load as `alcove exchange` loads it, or undefined where it would.
 */
export function editedConfigLoadError(
  configPath: string,
  serialized: string,
): unknown {
  try {
    const document = parseSensitiveYaml(
      serialized,
      configFileLabel(configPath),
    );
    takeInjectedAuth(document);
    parseExchangeSpec(document);
    return undefined;
  } catch (err) {
    return err;
  }
}
