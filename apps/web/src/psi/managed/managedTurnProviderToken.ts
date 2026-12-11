/**
 * The API token of the relay provider's TURN key a saved exchange's own relay
 * names (`OwnRelay.provider`): a plain string in
 * {@link MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME} under the record's `id`,
 * readable by anything that can read this origin's IndexedDB. It is written
 * and deleted only in the record's own transactions, in
 * `./managedExchangeStore.ts`; this module only reads it. Spec:
 * docs/spec/CREDENTIAL_STORAGE.md, Browser TURN provider token.
 */

import {
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
  runTransaction,
} from "./managedExchangeStore";

/**
 * The stored API token of the exchange `id`'s provider TURN key, or
 * `undefined` where none is stored or the stored value is not a non-empty
 * string.
 */
export async function getManagedTurnProviderToken(
  id: string,
): Promise<string | undefined> {
  const raw = await runTransaction(
    MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME).get(id);
      return (): unknown => read.result;
    },
  );
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/** Whether a token is stored for the exchange `id`, for a page that states
 * it without holding the token. */
export async function managedTurnProviderTokenSaved(
  id: string,
): Promise<boolean> {
  return (await getManagedTurnProviderToken(id)) !== undefined;
}
