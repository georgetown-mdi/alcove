import type { BcryptPbkdfRequest } from "../transport/browserSsh/bcryptPbkdf";

/** The worker did not run, which says nothing about the key file. */
export class BcryptWorkerFailedError extends Error {
  override readonly name = "BcryptWorkerFailedError";
  constructor() {
    super(
      "This page could not run a part it needs to open the key file. " +
        "Reload the page and choose the file again.",
    );
  }
}

function startWorker(): Worker {
  try {
    return new Worker(new URL("./bcryptPbkdf.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    // The constructor can throw as well as raise an error event.
    throw new BcryptWorkerFailedError();
  }
}

/**
 * Derive a key file's cipher key in a worker of its own, so the page stays
 * responsive. The passphrase's buffer is transferred to the worker, which
 * leaves the caller's empty. An abort ends the worker at once and rejects with
 * the signal's reason.
 */
export function bcryptPbkdfInWorker(
  request: BcryptPbkdfRequest,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = startWorker();
    const settle = (finish: () => void) => {
      worker.terminate();
      signal?.removeEventListener("abort", onAbort);
      finish();
    };
    const onAbort = () => settle(() => reject(signal?.reason as Error));
    signal?.addEventListener("abort", onAbort);
    const fail = () => settle(() => reject(new BcryptWorkerFailedError()));
    worker.onmessage = (
      event: MessageEvent<Uint8Array<ArrayBuffer> | null>,
    ) => {
      const { data } = event;
      if (data === null) fail();
      else settle(() => resolve(data));
    };
    // The events' own text is left out: it names only the script.
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage(request, [request.passphrase.buffer]);
  });
}
