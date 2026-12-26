import path from "node:path";

import { z } from "zod";

import { holdsPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { unnamedPartyIdentity } from "@alcove/linkage-terms/partyIdentityLabel";

import {
  IDENTITY_CONTROL_CHAR_MESSAGE,
  IDENTITY_CONTROL_CHAR_PATTERN,
  IDENTITY_DIRECTION_CHAR_MESSAGE,
  IDENTITY_DIRECTION_CHAR_PATTERN,
  IDENTITY_PRIVATE_KEY_MESSAGE,
  MAX_IDENTITY_LENGTH,
  jobSigningIdentityLocationSchema,
} from "@alcove/console-job-api/intentSchemas";

import {
  ConsoleShuttingDownError,
  SigningFingerprintBusyError,
} from "@jobs/jobErrors";
import {
  MAX_SIGNING_FINGERPRINT_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  SIGNING_CERTIFICATE_FILE_NAME,
  SigningIdentityLocationError,
  defaultSigningIdentity,
} from "@jobs/signingIdentity";
import {
  jobEmptyResponse,
  jobJsonResponse,
  readJobApiConfig,
} from "@jobs/gate";
import { formatFirstIssue } from "@jobs/schemaIssueMessage";

import { defineJobRoute } from "../../jobRoute";

import type { SigningFingerprintResult } from "@jobs/signingIdentity";

/**
 * The strict fingerprint body: an identity label to bind to a NEW identity,
 * whether to also write the public certificate out, and which mount location
 * holds the identity. `.strictObject` rejects any unmodeled key, and
 * `identityLocation` is a mount id plus path segments the SERVER resolves
 * against `JOB_SECRETS_DIR`, so the request still cannot name a path to read
 * or write. A blank label is refused by the test the CLI reads `--identity`
 * with, since the CLI takes a blank one as absent and would bind the working
 * folder's `alcove.yaml` name instead. The label is otherwise held to the
 * shared label contract (`@alcove/console-job-api/intentSchemas`): bounded by
 * {@link MAX_IDENTITY_LENGTH}, refused a leading `-`, and refused any control or
 * text-direction character and any private key material -- the last three are
 * critical rather than defensive, since the label binds into a long-lived
 * certificate every partner pins and displays, a NUL would otherwise be caught
 * only incidentally where the child is spawned, and a certificate bound to a
 * key-bearing label is one no terms document can name.
 */
const fingerprintBodySchema = z.strictObject({
  identity: z
    .string()
    .refine((label) => unnamedPartyIdentity(label) !== "absent", {
      message: "identity must not be blank",
    })
    .check(maxCodeUnits(MAX_IDENTITY_LENGTH))
    .regex(/^[^-]/, "identity must not begin with '-'")
    .refine((label) => !IDENTITY_CONTROL_CHAR_PATTERN.test(label), {
      message: IDENTITY_CONTROL_CHAR_MESSAGE,
    })
    .refine((label) => !IDENTITY_DIRECTION_CHAR_PATTERN.test(label), {
      message: IDENTITY_DIRECTION_CHAR_MESSAGE,
    })
    .refine((label) => !holdsPrivateKeyMaterial(label), {
      message: IDENTITY_PRIVATE_KEY_MESSAGE,
    }),
  exportCertificate: z.boolean().optional(),
  identityLocation: jobSigningIdentityLocationSchema.optional(),
});

/**
 * The strict upgrade body: `alcove signing fingerprint --upgrade` on the
 * identity at the console's default location, which keeps the name it is bound
 * to, so the body holds no label and no location.
 */
const upgradeBodySchema = z.strictObject({
  upgrade: z.literal(true),
  exportCertificate: z.boolean().optional(),
});

/** Whether a body asks for the upgrade, so it is held to that schema. */
function asksForUpgrade(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as Record<string, unknown>)["upgrade"] !== undefined
  );
}

/**
 * The typed 200 envelope for a fingerprint attempt that RAN: a completed attempt
 * is always a 200 with a discriminated body. Success includes the re-validated
 * fingerprint, whether this call created the identity, the two FILE
 * NAMES the console's copy points the operator at, the default identity's
 * folder on Windows, and the party name the identity is
 * bound to, as the CLI states it. Anything else
 * is a category (`refused` / `absent` / `timeout` / `error`), so the client
 * reads the outcome from the body rather than from the status.
 *
 * The bound name is the operator's own label out of their own mount, and it is
 * what lets the console state a divergence from the run's agreed terms before
 * the run is launched. It is free text from a file rather than a value this
 * schema admitted, so the client bounds it and the card escapes it where it
 * shows it.
 *
 * No container location crosses: the folder is sent only by the native
 * Windows install, where it is one of the operator's own account
 * ({@link identityPlace}).
 */
function fingerprintEnvelope(
  result: SigningFingerprintResult,
  place: IdentityPlace,
): Record<string, unknown> {
  if (result.kind !== "ok") return { status: result.kind };
  return {
    status: "ok",
    fingerprint: result.fingerprint,
    created: result.created,
    ...place,
    ...(result.certificateExported
      ? { certificateFileName: SIGNING_CERTIFICATE_FILE_NAME }
      : {}),
    boundIdentity: result.boundIdentity,
    ...(result.upgradable === true ? { upgradable: true } : {}),
    ...(result.replacedFingerprint !== undefined
      ? { replacedFingerprint: result.replacedFingerprint }
      : {}),
    ...(result.certificateExportFailed === true
      ? { certificateExportFailed: true }
      : {}),
  };
}

/** Where the envelope says the identity is. */
interface IdentityPlace {
  identityFileName: string;
  identityFolder?: string;
}

/**
 * The place the envelope reports: the default identity's file name, with its
 * folder on Windows, where that is the account's or the working folder
 * ({@link defaultSigningIdentity}), and the picked locator's LAST SEGMENT at a
 * configured location, echoed rather than composed. The body schema holds
 * `subPath` to at least one segment, so an empty locator never reaches here.
 */
function identityPlace(
  location: { subPath: Array<string> } | undefined,
): IdentityPlace {
  if (location !== undefined)
    return { identityFileName: location.subPath[location.subPath.length - 1] };
  const identity = defaultSigningIdentity(readJobApiConfig().dataRoot);
  return {
    identityFileName: path.basename(identity.path),
    ...(process.platform === "win32"
      ? { identityFolder: path.dirname(identity.path) }
      : {}),
  };
}

/**
 * `POST /api/jobs/signing/fingerprint` -- create-or-reuse this party's signing
 * identity at the location the operator configured and return its fingerprint,
 * so they can send it to their partner before a signed exchange.
 * Create-or-reuse at the console's default location
 * ({@link defaultSigningIdentity}); READ ONLY at
 * a location of the operator's own, where nothing there is answered `absent`.
 *
 * It is the console's whole signing-identity surface, narrow by design: it can
 * create-or-reuse, upgrade the identity at the default location
 * (`{ upgrade: true }`, which partners' pins follow), and export the PUBLIC
 * certificate, but cannot regenerate --
 * re-keying invalidates every partner-pinned fingerprint, so that coordinated
 * action stays on the command line (`alcove signing fingerprint --force`).
 *
 * The request contains an identity label, a boolean, and a mount locator ONLY;
 * the response contains a fingerprint, a created flag, file names, the default
 * identity's folder on Windows, and the bound party name ONLY -- never a
 * container path (child stderr is discarded before
 * it reaches this layer). `gateJobRoute` 404s a hosted build or an unset
 * `JOB_DATA_ROOT`; the body is capped at
 * {@link MAX_SIGNING_FINGERPRINT_BODY_BYTES} (413 over, 400 unparseable).
 *
 * `GET` reads the key already at the default location, for the accept page to
 * name: its fingerprint and the party name it is bound to, or `absent` or
 * `unreadable` ({@link JobManager.readDefaultSigningKey}). It makes no key.
 */
export const route = defineJobRoute({
  path: "/api/jobs/signing/fingerprint",
  handlers: {
    GET: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      let read: Awaited<ReturnType<typeof gate.manager.readDefaultSigningKey>>;
      try {
        read = await gate.manager.readDefaultSigningKey();
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        throw error;
      }
      const { kind, ...key } = read;
      return jobJsonResponse({ status: kind, ...key });
    },
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_SIGNING_FINGERPRINT_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);

      const upgrade = asksForUpgrade(body.value);
      const parsed = (
        upgrade ? upgradeBodySchema : fingerprintBodySchema
      ).safeParse(body.value);
      if (!parsed.success)
        return jobJsonResponse(
          { error: formatFirstIssue(parsed.error.issues) },
          400,
        );

      const identityLocation =
        "identityLocation" in parsed.data
          ? parsed.data.identityLocation
          : undefined;
      const exportCertificate = parsed.data.exportCertificate === true;
      // Read before the run, in the same turn as the manager resolves the path
      // it hands the child, so both are one file.
      const place = identityPlace(identityLocation);
      let result: SigningFingerprintResult;
      try {
        result = await gate.manager.resolveSigningFingerprint(
          "identity" in parsed.data
            ? {
                identityLabel: parsed.data.identity,
                exportCertificate,
                ...(identityLocation !== undefined ? { identityLocation } : {}),
              }
            : { upgrade: true, exportCertificate },
        );
      } catch (error) {
        // A request already in flight is a 409 (the busy convention), and a
        // console shutting down a 503. A location that names nothing in the
        // secrets mount is a 400 whose message holds a field path and a
        // reason, the shape every authoring rejection takes. Anything else
        // is an unexpected internal fault -- no detail crosses the boundary.
        if (error instanceof SigningFingerprintBusyError)
          return jobEmptyResponse(409);
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        if (error instanceof SigningIdentityLocationError)
          return jobJsonResponse({ error: error.message }, 400);
        return jobEmptyResponse(500);
      }
      return jobJsonResponse(fingerprintEnvelope(result, place));
    },
  },
});
