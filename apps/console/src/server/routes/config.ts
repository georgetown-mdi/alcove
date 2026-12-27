import {
  JobApiConfigError,
  jobEmptyResponse,
  jobJsonResponse,
} from "@jobs/gate";
import {
  MAX_CONFIG_HAND_BACK_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  NamedSigningIdentityChangedError,
  SigningIdentityLocationError,
} from "@jobs/signingIdentity";
import {
  jobConfigurationHandBackSchema,
  jobConfigurationSettingsSaveSchema,
} from "@alcove/console-job-api/intentSchemas";
import { ConfigurationLoadRefusedError } from "@jobs/configLoad";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { formatFirstIssue } from "@jobs/schemaIssueMessage";

import { defineJobRoute } from "../jobRoute";

import type { ConfigurationSettingsSaveResult } from "@jobs/jobManager";

/** The save's refusal where the identity location the receipts card holds
 * names no path in the secrets mount, so there is no identity path to write. */
const SIGNING_IDENTITY_LOCATION_UNRESOLVED_MESSAGE =
  "The console could not find the signing key file chosen under " +
  "Receipts and record keeping in your secrets folder. Choose the file " +
  "again, then try again.";

/** What leads the reason where the edit was refused. */
const EDIT_REFUSED_MESSAGE = "Your changes were not saved to alcove.yaml.";

/**
 * `GET /api/jobs/config` -- the command-line configuration the operator mounted
 * at `<JOB_DATA_ROOT>/alcove.yaml`, as the settings the console's authoring
 * forms edit. Shares `gateJobRoute` (404 when the API is disabled, no-store, no
 * CORS), and the `{ configured, ... }` shape family of `GET /api/jobs/inputs`
 * and `GET /api/jobs/rendezvous`.
 *
 * The body is `{ configured, present, document?, carriedThrough, warnings }`.
 * An absent file is `present: false` with no error -- a console whose operator
 * has authored nothing yet is the ordinary first run, not a fault.
 *
 * `document` is an explicit projection, never the parsed file: no credential,
 * no passphrase, no `@path` reference value, no shared secret, and no container
 * path. `carriedThrough` names the settings the page has no control for
 * and `warnings` the credential fields naming a file inside the working
 * folder; `inlineCredentials` and `consoleOwnedCredentials` name those stated
 * inline and those naming one of the console's own files -- names only in
 * each, since a setting's value is what can be the credential.
 * `unusedAuthentication` names a shared secret or an expiry the file states,
 * which no run uses, by name only. The one path
 * the body states is `inPlaceSigningIdentity`: the identity file a run of
 * the file signs with, as the file spells it. `sharedFolderHoldsWorkingFolder`
 * and `sharedFolderHoldsKeyFolder` judge a filedrop file's folders without
 * naming them.
 *
 * A file the console cannot open is a `400 { error }` naming the settings to fix
 * as the FILE spells them. The static `config` segment cannot be captured as a
 * job id: ids are validated as canonical v4 UUIDs before any use, which `config`
 * is not.
 *
 * `PUT /api/jobs/config` writes the operator's edits into an opened webrtc
 * configuration, editing the file in place: the body is a
 * {@link jobConfigurationHandBackSchema} hand-back, the file's `connection`
 * and every setting no step edits are kept from the file itself. `POST
 * /api/jobs/config` does the same for the own-side settings the steps changed
 * on an opened sftp or filedrop configuration, and the terms where they changed
 * them, with a {@link jobConfigurationSettingsSaveSchema} body. Both answer
 * `{ written: true }`, with `unchanged: true` where nothing was changed,
 * `warnings` where the edit warns of something, `reopenRefusal` where the file
 * was written but the console could not open it again, `connection` where a
 * `POST` changed the SFTP connection, as a `GET` states one, and `reopened`,
 * the body a `GET` answers, where the save changed `otherSettings`. A save
 * already running is a `409`. A refusal before the
 * edit is a `400 { error, reason? }`, with `reason: "configuration-changed"`
 * over a file that changed since it was opened or last saved here; a save
 * whose identity location names nothing in the secrets mount is one too. A
 * refused edit wrote nothing and adds `detail`, why it was refused.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      try {
        return jobJsonResponse(gate.manager.openMountedConfiguration());
      } catch (error) {
        if (error instanceof ConfigurationLoadRefusedError)
          return jobJsonResponse({ error: error.message }, 400);
        throw error;
      }
    },
    PUT: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_CONFIG_HAND_BACK_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);

      const parsed = jobConfigurationHandBackSchema.safeParse(body.value);
      if (!parsed.success)
        return jobJsonResponse(
          { error: formatFirstIssue(parsed.error.issues) },
          400,
        );
      let result: ConfigurationSettingsSaveResult;
      try {
        result = await gate.manager.handBackOpenedConfiguration(parsed.data);
      } catch (error) {
        return saveErrorResponse(error);
      }
      return saveResponse(result);
    },
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_CONFIG_HAND_BACK_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);

      const parsed = jobConfigurationSettingsSaveSchema.safeParse(body.value);
      if (!parsed.success)
        return jobJsonResponse(
          { error: formatFirstIssue(parsed.error.issues) },
          400,
        );
      let result: ConfigurationSettingsSaveResult;
      try {
        result = await gate.manager.saveOpenedConfigurationSettings(
          parsed.data,
        );
      } catch (error) {
        return saveErrorResponse(error);
      }
      return saveResponse(result);
    },
  },
});

/** The answer to a save the manager threw on, or the error rethrown. */
function saveErrorResponse(error: unknown): Response {
  if (error instanceof ConsoleShuttingDownError) return jobEmptyResponse(503);
  if (
    error instanceof ConfigurationLoadRefusedError ||
    error instanceof JobApiConfigError
  )
    return jobJsonResponse({ error: error.message }, 400);
  if (error instanceof NamedSigningIdentityChangedError)
    return jobJsonResponse({ error: error.message }, 400);
  if (error instanceof SigningIdentityLocationError)
    return jobJsonResponse(
      { error: SIGNING_IDENTITY_LOCATION_UNRESOLVED_MESSAGE },
      400,
    );
  throw error;
}

/** The answer to a save of the opened configuration, as both methods give
 * it. */
function saveResponse(result: ConfigurationSettingsSaveResult): Response {
  switch (result.kind) {
    case "saved":
      return jobJsonResponse({
        written: true,
        ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
        ...(result.reopenRefusal !== undefined
          ? { reopenRefusal: result.reopenRefusal }
          : {}),
        ...(result.connection !== undefined
          ? { connection: result.connection }
          : {}),
        ...(result.reopened !== undefined ? { reopened: result.reopened } : {}),
      });
    case "unchanged":
      return jobJsonResponse({ written: true, unchanged: true });
    case "busy":
      return jobEmptyResponse(409);
    case "refused":
      return jobJsonResponse(
        {
          error: result.message,
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        },
        400,
      );
    case "edit-refused":
      return jobJsonResponse(
        { error: EDIT_REFUSED_MESSAGE, detail: result.detail },
        400,
      );
  }
}
