import { z } from "zod";

import {
  jobSharedFoldersSchema,
  jobSigningIdentityLocationSchema,
} from "@alcove/console-job-api/intentSchemas";

import {
  MAX_SIGNING_FINGERPRINT_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { SigningIdentityLocationError } from "@jobs/signingIdentity";
import { formatFirstIssue } from "@jobs/schemaIssueMessage";

import { defineJobRoute } from "../../jobRoute";

/** The strict body: whose shared folders the exchange uses, and the identity
 * location it signs with, where that is not the default. */
const sharedSigningKeyBodySchema = z.strictObject({
  sharedFolders: jobSharedFoldersSchema,
  identityLocation: jobSigningIdentityLocationSchema.optional(),
});

/**
 * `POST /api/jobs/signing/shared` -- which of this party's signing keys a
 * shared-folder exchange shares with the partner, for the warning beside the
 * control that starts it. The body is `{ sharedKeys }`, each a word for the key
 * (`place`: `workingFolder`, `signingFolder` or `picked`), whether the exchange
 * signs with it (`signs`, absent where the console cannot tell), and whether
 * the kept file names it (`namedInFile`); no path crosses. It runs no child and
 * changes nothing. What the comparison can establish:
 * {@link JobManager.signingKeysInSharedFolders}.
 */
export const route = defineJobRoute({
  path: "/api/jobs/signing/shared",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const body = await readJobRequestBody(
        request,
        MAX_SIGNING_FINGERPRINT_BODY_BYTES,
      );
      if (body.kind === "too-large") return jobEmptyResponse(413);
      if (body.kind === "invalid") return jobEmptyResponse(400);
      const parsed = sharedSigningKeyBodySchema.safeParse(body.value);
      if (!parsed.success)
        return jobJsonResponse(
          { error: formatFirstIssue(parsed.error.issues) },
          400,
        );
      const { sharedFolders, identityLocation } = parsed.data;
      try {
        return jobJsonResponse({
          sharedKeys: gate.manager.signingKeysInSharedFolders({
            sharedFolders,
            ...(identityLocation !== undefined ? { identityLocation } : {}),
          }),
        });
      } catch (error) {
        if (error instanceof SigningIdentityLocationError)
          return jobJsonResponse({ error: error.message }, 400);
        throw error;
      }
    },
  },
});
