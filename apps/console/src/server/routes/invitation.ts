import {
  INVITATION_REFUSED_REASON,
  KEPT_CONFIGURATION_REFUSED_REASON,
} from "@alcove/console-job-api/consoleInvitation";
import {
  InvitationFilesLeftError,
  InvitationRefusedError,
  KeptConfigurationRefusedError,
} from "@jobs/jobErrors";
import {
  MAX_JOB_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { jobInvitationRequestSchema } from "@alcove/console-job-api/intentSchemas";

import { defineJobRoute } from "../jobRoute";

import { createErrorResponse } from "./index";

import type {
  InvitationFailedBody,
  InvitationRefusedBody,
  KeptConfigurationRefusedBody,
  MintedConsoleInvitation,
} from "@alcove/console-job-api/consoleInvitation";

/**
 * `POST /api/jobs/invitation` -- mint an invitation through the CLI: the
 * console composes the run's `alcove.yaml` into the working folder and runs
 * `alcove invite` over it offline, which writes `.alcove.key` and prints the
 * token (docs/spec/SERVER_JOB_SUBPROCESS.md, Invite invocation).
 *
 * The body is a {@link JobInvitationRequest}, read under the create's
 * byte cap. `201 { token, filesKept, locklessRendezvous? }`, `filesKept`
 * naming the exchange files already in the working folder before the CLI ran,
 * and `locklessRendezvous`, over a kept `alcove.yaml`, whether that file turns
 * the lockless rendezvous on. A kept `alcove.yaml` the console cannot read is
 * a `400 { reason: "kept-configuration-refused", detail }`, and no child runs.
 * A child that exited non-zero is a `400 {
 * reason: "invitation-refused", cliMessage, filesLeft, filesKept }`, `filesLeft`
 * naming the exchange files the console could not remove after it and
 * `filesKept` those already there before it ran. Any other failure
 * that left such files is a `500 { filesLeft }`. Every refusal about console
 * state answers as `POST /api/jobs` does, a mint already running among them.
 */
export const route = defineJobRoute({
  path: "/api/jobs/invitation",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const body = await readJobRequestBody(request, MAX_JOB_BODY_BYTES);
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const parsed = jobInvitationRequestSchema.safeParse(body.value);
      if (!parsed.success) return jobEmptyResponse(400);

      let minted: MintedConsoleInvitation;
      try {
        minted = await gate.manager.mintInvitation(parsed.data);
      } catch (error) {
        if (error instanceof InvitationRefusedError) {
          const refused: InvitationRefusedBody = {
            reason: INVITATION_REFUSED_REASON,
            cliMessage: error.cliMessage,
            filesLeft: [...error.filesLeft],
            filesKept: [...error.filesKept],
          };
          return jobJsonResponse(refused, 400);
        }
        if (error instanceof KeptConfigurationRefusedError) {
          const refused: KeptConfigurationRefusedBody = {
            reason: KEPT_CONFIGURATION_REFUSED_REASON,
            detail: error.detail,
          };
          return jobJsonResponse(refused, 400);
        }
        if (error instanceof InvitationFilesLeftError) {
          const failed: InvitationFailedBody = {
            filesLeft: [...error.filesLeft],
          };
          return jobJsonResponse(failed, 500);
        }
        return createErrorResponse(error) ?? jobEmptyResponse(500);
      }
      return jobJsonResponse(minted, 201);
    },
  },
});
