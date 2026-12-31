import { createMessagePipe } from "@alcove/connection/messageConnection";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { runExchange } from "@alcove/exchange/exchange";

// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";

import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

/** How many pairs a run of the saved `exchangeFile` over `row` finds against
 * a partner under `partnerTerms`, whose record is `partnerRow`. */
export async function pairsFound(
  exchangeFile: ExchangeSpec,
  row: Record<string, string>,
  partnerTerms: LinkageTerms,
  partnerRow: Record<string, string>,
): Promise<number> {
  const sent = partnerTerms.payload?.send?.map(({ name }) => name) ?? [];
  const partner = prepareManagedRerunExchange(
    {
      ...exchangeFile,
      linkageTerms: partnerTerms,
      expectedPartnerDeduplicate: undefined,
      metadata: [
        ...inferMetadata(Object.keys(partnerRow), []),
        ...sent.map((name) => ({
          name,
          type: "other" as const,
          role: "payload" as const,
          isPayload: true,
        })),
      ],
      standardization: undefined,
    },
    [
      {
        ...partnerRow,
        ...Object.fromEntries(sent.map((name) => [name, "value"])),
      },
    ],
    [...Object.keys(partnerRow), ...sent],
  );
  const own = prepareManagedRerunExchange(
    exchangeFile,
    [row],
    Object.keys(row),
  );
  const psiLibrary = await PSI();
  const [partnerEnd, ownEnd] = createMessagePipe();
  const [, result] = await Promise.all([
    runExchange(partnerEnd, "initiator", partner, { psiLibrary }),
    runExchange(ownEnd, "responder", own, { psiLibrary }),
  ]);
  return result.associationTable?.[0].length ?? 0;
}
