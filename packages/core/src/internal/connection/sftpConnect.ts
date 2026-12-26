// Pure helpers and constants the SFTP connect path shares across its three
// host-key verifier forms; the methods that close over session state live on
// SftpSession (./sftpSession). Host-key rationale: docs/SECURITY_DESIGN.md and
// docs/spec/SFTP_CONNECTION.md, SFTP host-key verification.

/**
 * View an ssh2 hostVerifier `keyBlob` as a Uint8Array over the same bytes. The
 * Buffer is a view into a larger one, so the offset and length must pass
 * through.
 *
 * @internal
 */
export const hostKeyBlob = (keyBlob: Buffer): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    keyBlob.buffer as ArrayBuffer,
    keyBlob.byteOffset,
    keyBlob.byteLength,
  );

/**
 * Deliver an ssh2 hostVerifier verdict, swallowing any throw: a verdict the
 * async check delivers after the handshake has torn down is moot, and an
 * escaped throw would be an unhandled rejection. What the pinned ssh2 does with
 * a late verdict: docs/spec/SFTP_STACK.md#host-key-diagnostics-and-authentication.
 *
 * @internal
 */
export const settleVerify = (
  verify: (permitted: boolean) => void,
  permitted: boolean,
): void => {
  try {
    verify(permitted);
  } catch {
    // swallow: see settleVerify header
  }
};
