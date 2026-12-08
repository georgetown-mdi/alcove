import {
  ConfigurationSaveBusyError,
  ConsoleShuttingDownError,
  refusalCliMessage,
} from "@jobs/jobManager";
import {
  MAX_CONFIG_HAND_BACK_BODY_BYTES,
  MAX_CONFIG_SETTINGS_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  jobConfigurationHandBackSchema,
  jobConfigurationSettingsSchema,
} from "@jobContract/intentSchemas";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConfigurationHandBackRefusedError } from "@jobs/configHandBack";
import { ConfigurationLoadRefusedError } from "@jobs/configLoad";
import { SigningIdentityLocationError } from "@jobs/signingIdentity";
import { formatFirstIssue } from "@jobs/schemaIssueMessage";

import { defineJobRoute } from "../jobRoute";

/** The save's refusal where the identity location the receipts card holds
 * names no path in the secrets mount, so there is no identity path to write. */
const SIGNING_IDENTITY_LOCATION_UNRESOLVED_MESSAGE =
  "The console could not find the signing identity file chosen under " +
  "Receipts and record keeping in your secrets folder. Choose the file " +
  "again, then try again.";

/** What leads the CLI's own reason when `alcove config set` refused. */
const CONFIG_SET_REFUSED_MESSAGE =
  "alcove config set did not save your changes to alcove.yaml.";

/** The cause link's head for the CLI's reason. */
const CONFIG_SET_CAUSE_HEAD = "alcove config set";

/** The save's failure where the command could not be run or did not finish. */
const CONFIG_SET_FAILED_MESSAGE =
  "The console could not run alcove config set, so your changes were not " +
  "saved. Save again.";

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
 * path. `carriedThrough` names the settings the console holds without an editor
 * and `warnings` the credential fields it cannot pre-fill -- names only in both,
 * since a setting's value is what can be the credential. The one path the body
 * states is `inPlaceSigningIdentity`, for a webrtc file run in place: the
 * identity file that run signs with, as the file spells it.
 *
 * The configuration as this read found it is what a run of the opened
 * configuration composes its recurring-run hand-off from, so a file changed
 * between this read and the run is reported on the run rather than exported.
 *
 * A file the console cannot open is a `400 { error }` naming the settings to fix
 * as the FILE spells them. The static `config` segment cannot be captured as a
 * job id: ids are validated as canonical v4 UUIDs before any use, which `config`
 * is not.
 *
 * `PUT /api/jobs/config` hands the operator's edits back into that file, for a
 * webrtc configuration: the body is a {@link jobConfigurationHandBackSchema}
 * hand-back, the file's `connection` and every setting no step edits are kept
 * from the file itself, and the answer is `{ written: true }`, with
 * `unchanged: true` where the file already stated those settings and was left
 * as it is -- nothing of the document crosses back. A hand-back the file or
 * the settings refuse is a `400 { error }`, as is one whose identity location
 * names nothing in the secrets mount, and one over a file that a run
 * is using, or that changed since it was opened or last saved here, which
 * adds `reason: "configuration-changed"`. A hand-back while a settings save
 * runs is a `409`.
 *
 * `POST /api/jobs/config` writes the own-side settings the steps changed into
 * an opened sftp or filedrop configuration by running `alcove config set` on
 * it: the body is a {@link jobConfigurationSettingsSchema} body and the answer
 * is the PUT's `{ written: true }`, with `unchanged: true` where nothing was
 * changed, and `reopenRefusal` where the file was written but the console
 * could not open it again. A save already running is a `409`. A refusal
 * before the command runs, a configuration on another channel included, is a
 * `400 { error, reason? }` as the PUT's; one by the command adds
 * `cliMessage`, its labelled stderr tail, or null where it wrote none.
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
      let written: boolean;
      try {
        ({ written } = gate.manager.handBackOpenedConfiguration(parsed.data));
      } catch (error) {
        if (error instanceof ConfigurationSaveBusyError)
          return jobEmptyResponse(409);
        if (error instanceof ConfigurationHandBackRefusedError)
          return jobJsonResponse(
            {
              error: error.message,
              ...(error.reason !== undefined ? { reason: error.reason } : {}),
            },
            400,
          );
        if (error instanceof ConfigurationLoadRefusedError)
          return jobJsonResponse({ error: error.message }, 400);
        if (error instanceof SigningIdentityLocationError)
          return jobJsonResponse(
            { error: SIGNING_IDENTITY_LOCATION_UNRESOLVED_MESSAGE },
            400,
          );
        throw error;
      }
      return jobJsonResponse(
        written ? { written: true } : { written: true, unchanged: true },
      );
    },
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(
        request,
        MAX_CONFIG_SETTINGS_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);

      const parsed = jobConfigurationSettingsSchema.safeParse(body.value);
      if (!parsed.success)
        return jobJsonResponse(
          { error: formatFirstIssue(parsed.error.issues) },
          400,
        );
      let result: Awaited<
        ReturnType<typeof gate.manager.saveOpenedConfigurationSettings>
      >;
      try {
        result = await gate.manager.saveOpenedConfigurationSettings(
          parsed.data,
        );
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        if (error instanceof ConfigurationLoadRefusedError)
          return jobJsonResponse({ error: error.message }, 400);
        throw error;
      }
      switch (result.kind) {
        case "saved":
          return jobJsonResponse(
            result.reopenRefusal !== undefined
              ? { written: true, reopenRefusal: result.reopenRefusal }
              : { written: true },
          );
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
        case "cli-refused":
          return jobJsonResponse(
            {
              error: CONFIG_SET_REFUSED_MESSAGE,
              cliMessage: refusalCliMessage(
                CONFIG_SET_CAUSE_HEAD,
                result.stderrTail,
              ),
            },
            400,
          );
        case "failed":
          return jobJsonResponse({ error: CONFIG_SET_FAILED_MESSAGE }, 400);
      }
    },
  },
});
