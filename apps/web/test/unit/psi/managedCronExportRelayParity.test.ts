import { describe, expect, test } from "vitest";

import {
  COMMAND_LINE_EXPORT_LINKAGE_TERMS,
  COMMAND_LINE_EXPORT_OWN_TURN_URL,
  COMMAND_LINE_EXPORT_RELAY_CASES,
  COMMAND_LINE_EXPORT_RELAY_REGISTRAR,
} from "@alcove/exchange-file/testing/commandLineExportRelayDocuments";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { composeManagedCronExportConfig } from "@psi/managed/managedCronExport";

// The web half of the set imported from the library above; its module header
// states the design.

describe("the command-line export relay set", () => {
  test.each(
    Object.values(COMMAND_LINE_EXPORT_RELAY_CASES).map(
      (one) => [one.because, one] as const,
    ),
  )("%s", (_because, one) => {
    const record = buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: one.locator,
        linkageTerms: COMMAND_LINE_EXPORT_LINKAGE_TERMS,
      }),
      side: one.side,
      sharedSecret: generateSharedSecret(),
      relayRegistrar: COMMAND_LINE_EXPORT_RELAY_REGISTRAR,
      ownRelay: { turn: [COMMAND_LINE_EXPORT_OWN_TURN_URL], stun: [] },
    });
    expect(
      parseSensitiveYaml(
        composeManagedCronExportConfig(record).config.text,
        "exported alcove.yaml",
      ),
    ).toEqual(parseSensitiveYaml(one.document, "the set's document"));
  });
});
