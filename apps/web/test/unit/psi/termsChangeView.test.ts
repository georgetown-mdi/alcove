import { expect, test } from "vitest";

import { termsChangeView } from "@psi/termsChangeView";

test("a raw column name is redacted and escaped as the command line does", () => {
  const key =
    "-----BEGIN PRIVATE KEY----- MIIEvQIBADANBg -----END PRIVATE KEY-----";
  const [section] = termsChangeView(
    {
      received: { added: [key, "a\u001b[31mb"], removed: [] },
      sent: undefined,
      partnerDeduplicate: undefined,
      otherTerms: [],
    },
    false,
  );
  expect(section.entries).toEqual(["[redacted private key]", "a\\x1b[31mb"]);
});
