import { describe, expect, test } from "vitest";

import { migrationChainEnd } from "@alcove/document-schema/formatMigration";
import { KEY_FILE_MIGRATIONS } from "../../src/config/keyFile.ts";
import {
  EXCHANGE_KEYS_MIGRATIONS,
  EXCHANGE_RECORD_MIGRATIONS,
} from "../../src/records/exchangeRecord.ts";
import { SIGNED_RECEIPT_MIGRATIONS } from "../../src/records/signedReceipt.ts";

import type { FormatMigrations } from "@alcove/document-schema/formatMigration";

describe("this build's migration tables", () => {
  test.each([
    ["key file", KEY_FILE_MIGRATIONS],
    ["exchange record", EXCHANGE_RECORD_MIGRATIONS],
    ["verification keys", EXCHANGE_KEYS_MIGRATIONS],
    ["signed receipt", SIGNED_RECEIPT_MIGRATIONS],
  ] as Array<[string, FormatMigrations<unknown>]>)(
    "every %s step leads from a distinct version to the current one",
    (_name, migrations) => {
      const froms = migrations.steps.map((step) => step.from);
      expect(new Set(froms).size).toBe(froms.length);
      expect(froms).not.toContain(migrations.current);
      for (const from of froms)
        expect(migrationChainEnd(migrations, from).reaches).toBe(true);
    },
  );
});
