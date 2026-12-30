import { expectTypeOf, test } from "vitest";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ExchangeDataSpec } from "../src/exchange.ts";

type FileSettings = Omit<
  ExchangeSpec,
  "connection" | "authentication" | "keyStore" | "linkageTerms"
> &
  Partial<Pick<ExchangeSpec, "linkageTerms">>;

// The typecheck fails this test, not the run: a setting added to, renamed in or
// retyped in one of the two alone would otherwise be dropped with no error.
test("the data spec holds the exchange file's settings, field for field", () => {
  expectTypeOf<keyof ExchangeDataSpec>().toEqualTypeOf<keyof FileSettings>();
  expectTypeOf<Required<ExchangeDataSpec>>().toEqualTypeOf<
    Required<{ [K in keyof FileSettings]: FileSettings[K] }>
  >();
});
