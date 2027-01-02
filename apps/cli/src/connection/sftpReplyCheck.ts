// Checks that what an SFTP server answers a request with is a reply of the
// type that request draws. ssh2 gives a callback the contents of any
// well-formed reply as its value, and ssh2-sftp-client and ssh2's own file
// streams read a callback without an error as success.
// Re-verify on any bump: docs/spec/SFTP_STACK.md.

import { unusableReplyError } from "./sftpLivenessGuard";

/** The `code` of the error a request fails with here. ssh2-sftp-client makes
 * an error of its own from it and keeps the code, where a status is a number. */
const UNUSABLE_REPLY_CODE = "ALCOVE_UNUSABLE_SFTP_REPLY";

type ReplyCallback = (err?: unknown, ...reply: unknown[]) => void;

interface SftpRequestTable {
  /** The requests awaiting a reply, by id. */
  _requests?: Record<number, { cb?: ReplyCallback } | undefined>;
  /** The id of the request sent last. */
  _writeReqid?: number;
}

const isStatusAlone = (...reply: unknown[]): boolean => reply[0] === undefined;

const isAttributes = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !Buffer.isBuffer(value);

// By ssh2 method: whether a reply without an error is one the request draws.
// A read's data comes with its length, which no other reply has.
const REPLY_CHECKS: Record<string, (...reply: unknown[]) => boolean> = {
  close: isStatusAlone,
  lstat: isAttributes,
  open: (handle) => Buffer.isBuffer(handle),
  read: (data, length) => data === undefined || typeof length === "number",
  rename: isStatusAlone,
  stat: isAttributes,
  unlink: isStatusAlone,
  write: isStatusAlone,
};

/**
 * Makes each request of `sftp`, an ssh2 SFTPWrapper, that `REPLY_CHECKS` names
 * fail where the server answers it with a reply of another type. Call once per
 * wrapper. The check is on the request itself, because ssh2's `write` drops
 * the reply before its callback.
 *
 * A write that fails so fails the close of its file too, the error by which
 * ssh2's write stream fails the whole put.
 */
export function refuseUnusableReplies(sftp: object): void {
  const requests = sftp as SftpRequestTable;
  const methods = sftp as Record<string, unknown>;
  const unwrittenHandles = new WeakSet<object>();
  for (const [method, isUsable] of Object.entries(REPLY_CHECKS)) {
    const send = methods[method];
    if (typeof send !== "function" || requests._requests === undefined)
      continue;
    methods[method] = (...args: unknown[]): void => {
      const lastId = requests._writeReqid;
      Reflect.apply(send, sftp, args);
      const id = requests._writeReqid;
      // An empty write sends nothing.
      if (id === undefined || id === lastId) return;
      const request = requests._requests?.[id];
      const deliver = request?.cb;
      if (request === undefined || deliver === undefined) return;
      const [target] = args;
      const handle = Buffer.isBuffer(target) ? target : undefined;
      request.cb = (err, ...reply) => {
        const unwritten =
          method === "close" &&
          handle !== undefined &&
          unwrittenHandles.has(handle);
        if (!unwritten && (err || isUsable(...reply))) {
          deliver(err, ...reply);
          return;
        }
        if (method === "write" && handle !== undefined)
          unwrittenHandles.add(handle);
        deliver(
          Object.assign(new Error("a reply of the wrong type"), {
            code: UNUSABLE_REPLY_CODE,
          }),
        );
      };
    };
  }
}

/** `error`, or the terminal error for an unusable reply where that is what
 * failed the `operation`. */
export function explainUnusableReply(
  error: unknown,
  operation: string,
  path: string,
): unknown {
  const { code } = (error ?? {}) as { code?: unknown };
  return code === UNUSABLE_REPLY_CODE
    ? unusableReplyError(operation, path)
    : error;
}
