import { bcryptPbkdf } from "../transport/browserSsh/bcryptPbkdf";

import type { BcryptPbkdfRequest } from "../transport/browserSsh/bcryptPbkdf";

/**
 * The off-main-thread entry for one bcrypt_pbkdf derivation. It answers one
 * request with the derived bytes, transferred, or `null` where it failed: a
 * rejection here reaches no error event of the page's. Its client ends it.
 */

// Worker globals are not in the app's DOM lib; narrow `globalThis` to what this
// entry uses rather than pulling the WebWorker lib into the whole program.
interface WorkerScope {
  onmessage: ((event: { data: BcryptPbkdfRequest }) => void) | null;
  postMessage: (
    message: Uint8Array<ArrayBuffer> | null,
    transfer: Array<Transferable>,
  ) => void;
}
const scope = globalThis as unknown as WorkerScope;

scope.onmessage = async ({ data }) => {
  const derived = await bcryptPbkdf(data).catch(() => null);
  data.passphrase.fill(0);
  scope.postMessage(derived, derived === null ? [] : [derived.buffer]);
};
