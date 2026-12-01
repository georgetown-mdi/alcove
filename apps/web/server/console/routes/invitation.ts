import {
  InvitationMintBusyError,
  InvitationRefusedError,
} from "@jobs/jobManager";
import {
  MAX_JOB_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { INVITATION_REFUSED_REASON } from "@jobContract/consoleInvitation";
import { jobWebrtcInvitationRequestSchema } from "@jobContract/intentSchemas";

import { defineJobRoute } from "../jobRoute";

import { createErrorResponse } from "./index";

import type {
  InvitationRefusedBody,
  MintedConsoleInvitation,
} from "@jobContract/consoleInvitation";

/**
 * `POST /api/jobs/invitation` -- mint a webrtc invitation through the CLI:
 * the console composes the run's `alcove.yaml` into the working folder and
 * runs `alcove invite` over it offline, which writes `.alcove.key` and prints
 * the token (docs/spec/SERVER_JOB_API.md, Invite invocation).
 *
 * The body is a {@link JobWebrtcInvitationRequest}, read under the create's
 * byte cap. `201 { invitation, token }`: the id each run of the invitation
 * names, and the token. A child that exited non-zero is a `400 { reason:
 * "invitation-refused", cliMessage }`, with nothing left in the working
 * folder. Every refusal about console state answers as `POST /api/jobs`
 * does; a mint already running is an empty `409`.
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
      const parsed = jobWebrtcInvitationRequestSchema.safeParse(body.value);
      if (!parsed.success) return jobEmptyResponse(400);

      let minted: MintedConsoleInvitation;
      try {
        minted = await gate.manager.mintWebrtcInvitation(parsed.data);
      } catch (error) {
        if (error instanceof InvitationRefusedError) {
          const refused: InvitationRefusedBody = {
            reason: INVITATION_REFUSED_REASON,
            cliMessage: error.cliMessage,
          };
          return jobJsonResponse(refused, 400);
        }
        if (error instanceof InvitationMintBusyError)
          return jobEmptyResponse(409);
        return createErrorResponse(error) ?? jobEmptyResponse(500);
      }
      return jobJsonResponse(minted, 201);
    },
  },
});
