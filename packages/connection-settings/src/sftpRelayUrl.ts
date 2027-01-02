/**
 * The address of an SFTP relay (docs/spec/SFTP_RELAY.md): the `wss://` url a
 * browser party dials to reach its partner's SFTP server. An invitation's
 * sftp endpoint may name one, and a browser party may set its own in place of
 * it; both are held to {@link sftpRelayUrlRefusal}
 * (docs/spec/INVITATION_TOKEN.md#the-sftp-relay-url).
 */

import { z } from "zod";

import { quotesValue } from "@alcove/document-schema/quotedValue";
import { UsageError } from "@alcove/errors/errors";

/** Upper bound on an SFTP relay url, in UTF-16 code units. */
export const MAX_SFTP_RELAY_URL_LENGTH = 1024;

/**
 * Characters an SFTP relay url may not hold anywhere: `@`, which turns what
 * precedes it into userinfo and moves the host; `\`, which the URL parser
 * reads as `/` in a `wss:` url, ending the host; `?` and `#`, which end the
 * path; `%`, which a dial decodes; whitespace and control characters, which
 * the parser deletes or rewrites. The signaling host's rule
 * (docs/spec/WEBRTC_TRANSPORT.md#broker-socket) applied to the whole url.
 */
const SFTP_RELAY_URL_REFUSED_CHARACTERS = /[@\\?#%]|\s|\p{Cc}/u;

/** Why {@link sftpRelayUrlRefusal} refused a url. */
export type SftpRelayUrlProblem =
  "tooLong" | "delimiter" | "notUrl" | "notWss" | "portZero" | "notCanonical";

/** The refusal of an SFTP relay url, naming the rule it broke in `problem`. */
export class SftpRelayUrlError extends UsageError {
  readonly problem: SftpRelayUrlProblem;
  constructor(problem: SftpRelayUrlProblem, message: string) {
    super(message);
    this.name = "SftpRelayUrlError";
    this.problem = problem;
  }
}

/** The one SFTP relay url the messages and the fields give as an example. */
export const SFTP_RELAY_URL_EXAMPLE = "wss://relay.example.org/sftp";

/**
 * Why `url` cannot name an SFTP relay, or `undefined` when it can: a `wss:`
 * url of at most {@link MAX_SFTP_RELAY_URL_LENGTH} code units, holding none of
 * the refused characters, with a port other than 0, written as the URL
 * parser's `href` gives it back (an empty path may omit its slash). The
 * message starts with `name`, the field as its reader knows it, and never
 * repeats the url, which can hold a user name or password.
 */
export function sftpRelayUrlRefusal(
  url: string,
  name: string,
): SftpRelayUrlError | undefined {
  const problem = sftpRelayUrlProblem(url);
  if (problem === undefined) return undefined;
  return new SftpRelayUrlError(
    problem,
    url.startsWith("wss://")
      ? `${name} is not a valid url; write it like ${SFTP_RELAY_URL_EXAMPLE}`
      : `${name} must start with wss://, for example ${SFTP_RELAY_URL_EXAMPLE}`,
  );
}

function sftpRelayUrlProblem(url: string): SftpRelayUrlProblem | undefined {
  if (url.length > MAX_SFTP_RELAY_URL_LENGTH) return "tooLong";
  if (SFTP_RELAY_URL_REFUSED_CHARACTERS.test(url)) return "delimiter";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "notUrl";
  }
  if (parsed.protocol !== "wss:") return "notWss";
  if (parsed.port === "0") return "portZero";
  const canonical = parsed.href;
  const omitsEmptyPathSlash =
    parsed.pathname === "/" && `${url}/` === canonical;
  return url !== canonical && !omitsEmptyPathSlash ? "notCanonical" : undefined;
}

/**
 * A string schema holding the url to {@link sftpRelayUrlRefusal}, whose
 * refusal becomes the issue message, starting with `name`, and names the rule
 * in `params.sftpRelayUrlProblem`.
 */
export function sftpRelayUrlSchema(name: string): z.ZodType<string> {
  return z.string().superRefine((url, ctx) => {
    const refusal = sftpRelayUrlRefusal(url, name);
    if (refusal !== undefined)
      ctx.addIssue({
        code: "custom",
        message: refusal.message,
        params: {
          sftpRelayUrlProblem: refusal.problem,
          ...(refusal.problem === "notCanonical"
            ? quotesValue(
                `${name} is not in canonical form; write it as ` +
                  `${SFTP_RELAY_URL_FORM}, with the host in lowercase and no ` +
                  "port 443",
              )
            : {}),
        },
      });
  });
}
