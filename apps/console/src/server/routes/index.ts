import {
  ACCEPTANCE_CHOICES_REFUSED_REASON,
  ACCEPTANCE_REFUSED_REASON,
} from "@alcove/console-job-api/consoleInvitation";
import {
  AcceptanceChoicesRefusedError,
  AcceptanceRefusedError,
  ConfigurationSaveBusyError,
  ConsoleShuttingDownError,
  ExchangeBusyError,
  HeldCredentialServerChangedError,
  InvitationMintBusyError,
  InvitationNotHeldError,
  JobIntentUncomposableError,
  JobRendezvousRetainRequiredError,
  JobRendezvousUnavailableError,
  JobSftpCredentialConsoleOwnedError,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
  SftpUnavailableError,
  SignalingServerChangedError,
  SignalingServerUnavailableError,
  TermsApplyBusyError,
  TermsUpdateBusyError,
} from "@jobs/jobErrors";
import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  INVITATION_NOT_HELD_REFUSAL,
  MOUNTED_KEY_FILE_ABSENT_REFUSAL,
  MOUNTED_KEY_FILE_INVALID_REFUSAL,
  MOUNTED_KEY_FILE_NEWER_REFUSAL,
  MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL,
  OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL,
  RENDEZVOUS_RETAIN_REQUIRED_REFUSAL,
  SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
  SFTP_SERVER_CHANGED_REFUSAL,
  SFTP_URL_DIRECTORY_REFUSAL,
  WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
  WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL,
  WORKING_FOLDER_INVITATION_ABSENT_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
} from "@alcove/console-job-api/jobCreateRefusal";
import {
  MAX_JOB_BODY_BYTES,
  gateJobRoute,
  readJobRequestBody,
} from "@jobs/routeSupport";
import {
  NamedSigningIdentityChangedError,
  SigningIdentityLocationError,
} from "@jobs/signingIdentity";
import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { JobInputNotFoundError } from "@jobs/workInputs";
import { MountedKeyFileRefusedError } from "@jobs/mountedKeyFile";
import { WorkingFolderFilesRefusedError } from "@jobs/workingFolderExchangeFiles";
import { ZeroSetupRemoteDirectoryError } from "@jobs/intentArgv";
import { jobCreateIntentSchema } from "@alcove/console-job-api/intentSchemas";

import { defineJobRoute } from "../jobRoute";

import type {
  AcceptanceChoicesRefusedBody,
  AcceptanceRefusedBody,
  CreatedJob,
} from "@alcove/console-job-api/consoleInvitation";
import type { JobCreateRefusalReason } from "@alcove/console-job-api/jobCreateRefusal";
import type { MountedKeyFileFault } from "@jobs/mountedKeyFile";

const MOUNTED_KEY_FILE_REFUSALS: Record<
  MountedKeyFileFault,
  JobCreateRefusalReason
> = {
  absent: MOUNTED_KEY_FILE_ABSENT_REFUSAL,
  invalid: MOUNTED_KEY_FILE_INVALID_REFUSAL,
  newer: MOUNTED_KEY_FILE_NEWER_REFUSAL,
};

/** What a create answers an error with: a status and a JSON body, or no
 * body. */
interface CreateErrorAnswer {
  status: number;
  body?: object;
}

/** A create rejection naming its refusal with a token and nothing else. */
function refusalAnswer(
  reason: JobCreateRefusalReason,
  status = 400,
): CreateErrorAnswer {
  return { status, body: { reason } };
}

function answerJson(body: object, status: number): CreateErrorAnswer {
  return { status, body };
}

function answerEmpty(status: number): CreateErrorAnswer {
  return { status };
}

/** One row of {@link CREATE_ERROR_RESPONSES}: the answer to an error of
 * `errorClass`, or undefined for any other error. */
type CreateErrorResponse = (error: unknown) => CreateErrorAnswer | undefined;

function answering<TError extends Error>(
  errorClass: abstract new (...args: Array<never>) => TError,
  respond: (error: TError) => CreateErrorAnswer,
): CreateErrorResponse {
  return (error) => (error instanceof errorClass ? respond(error) : undefined);
}

/** The answer to each error a create can throw, the first matching row
 * answering; an error no row matches is the empty 500. */
const CREATE_ERROR_RESPONSES: ReadonlyArray<CreateErrorResponse> = [
  // The single slot is occupied: return its occupant's id (only) so the
  // browser can re-attach to the running exchange.
  answering(ExchangeBusyError, (error) =>
    answerJson({ id: error.activeJobId }, 409),
  ),
  answering(ConsoleShuttingDownError, () => answerEmpty(503)),
  // An invitation is being minted, which writes the working folder's files.
  answering(InvitationMintBusyError, () => answerEmpty(409)),
  // Settings are being saved to the configuration the run would compose from.
  answering(ConfigurationSaveBusyError, () => answerEmpty(409)),
  // A partner's terms change is being applied to the working folder's file.
  answering(TermsApplyBusyError, () => answerEmpty(409)),
  // A terms update is being made from the working folder's file.
  answering(TermsUpdateBusyError, () => answerEmpty(409)),
  // `alcove accept` refused the invitation: its message, which the one sink
  // showing it escapes, and the files already in the working folder before it
  // ran.
  answering(AcceptanceRefusedError, (error) => {
    const refused: AcceptanceRefusedBody = {
      reason: ACCEPTANCE_REFUSED_REASON,
      cliMessage: error.cliMessage,
      filesKept: [...error.filesKept],
    };
    return answerJson(refused, 400);
  }),
  // The invitation is accepted and its files stay, and this party's choices
  // could not be written into the alcove.yaml there: why, which the one sink
  // showing it escapes.
  answering(AcceptanceChoicesRefusedError, (error) => {
    const refused: AcceptanceChoicesRefusedBody = {
      reason: ACCEPTANCE_CHOICES_REFUSED_REASON,
      detail: error.detail,
    };
    return answerJson(refused, 400);
  }),
  answering(ZeroSetupRemoteDirectoryError, () =>
    refusalAnswer(SFTP_URL_DIRECTORY_REFUSAL),
  ),
  answering(JobSftpCredentialConsoleOwnedError, () =>
    refusalAnswer(SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL),
  ),
  // The opened sftp configuration names another server than the one the held
  // credential was supplied for: the token and the server the file names now,
  // which carries no credential.
  answering(HeldCredentialServerChangedError, (error) => ({
    status: 400,
    body: {
      reason: SFTP_SERVER_CHANGED_REFUSAL,
      ...(error.server !== undefined ? { server: error.server } : {}),
    },
  })),
  // The key file beside the opened configuration is missing, is not a key
  // file, or a newer Alcove wrote it. The token says which, and nothing read
  // from the file.
  answering(MountedKeyFileRefusedError, (error) =>
    refusalAnswer(MOUNTED_KEY_FILE_REFUSALS[error.fault]),
  ),
  // A signed run in place of a file signing with another identity than the
  // console's.
  answering(MountedSigningIdentityMismatchError, () =>
    refusalAnswer(MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL),
  ),
  answering(OpenedConfigurationNotRunnableError, () =>
    refusalAnswer(OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL),
  ),
  // A filedrop run on a console with separate inbound and outbound folders
  // that does not keep every file.
  answering(JobRendezvousRetainRequiredError, () =>
    refusalAnswer(RENDEZVOUS_RETAIN_REQUIRED_REFUSAL),
  ),
  // An inviter's run finds an alcove.yaml or .alcove.key that is not its
  // invitation's mint, or a retry finds its alcove.yaml changed: the token
  // says whether they are the pair an earlier exchange on this console left.
  // An inviter's run finding neither file of its invitation's mint is refused
  // by its own token. A folder that refused the write is a server-side 500,
  // named so the operator is sent to the mount.
  answering(WorkingFolderFilesRefusedError, (error) => {
    switch (error.fault) {
      case "present":
        return refusalAnswer(
          error.heldByConsoleExchange
            ? WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL
            : WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
        );
      case "absent":
        return refusalAnswer(WORKING_FOLDER_INVITATION_ABSENT_REFUSAL);
      case "unwritable":
        return refusalAnswer(WORKING_FOLDER_UNWRITABLE_REFUSAL, 500);
    }
  }),
  // The invitation names a coordination server other than the one the
  // console holds, which a later change on another tab or a restart replaced
  // or forgot.
  answering(SignalingServerChangedError, () =>
    refusalAnswer(COORDINATION_SERVER_CHANGED_REFUSAL),
  ),
  // The acceptance names an invitation the console no longer holds, as after
  // its exchange started or a restart.
  answering(InvitationNotHeldError, () =>
    refusalAnswer(INVITATION_NOT_HELD_REFUSAL),
  ),
  // Core refused a mint's composed configuration, a run's allowed-relays edit,
  // an acceptance's authored connection or the alcove.yaml it wrote; the body
  // states why.
  answering(JobIntentUncomposableError, (error) =>
    answerJson({ error: error.detail }, 400),
  ),
  // A mint's identity location is a file alcove.yaml does not name now: the
  // body says so and what to do. A job's is the mismatch above.
  answering(NamedSigningIdentityChangedError, (error) =>
    answerJson({ error: error.message }, 400),
  ),
  // A mounted input that names no regular file, a filedrop intent with no
  // rendezvous directory configured, an sftp intent with no connection
  // authored, a webrtc intent with no coordination server authored, or a
  // signing identity location that names nothing in the secrets mount is a
  // 400 (the manager left no workdir behind).
  answering(JobInputNotFoundError, () => answerEmpty(400)),
  answering(JobRendezvousUnavailableError, () => answerEmpty(400)),
  answering(SftpUnavailableError, () => answerEmpty(400)),
  answering(SignalingServerUnavailableError, () => answerEmpty(400)),
  answering(SigningIdentityLocationError, () => answerEmpty(400)),
];

/** The answer the first row of {@link CREATE_ERROR_RESPONSES} matching
 * `error` gives, or undefined where none matches. */
function createErrorAnswer(error: unknown): CreateErrorAnswer | undefined {
  for (const respond of CREATE_ERROR_RESPONSES) {
    const answer = respond(error);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

/** The response {@link CREATE_ERROR_RESPONSES} gives `error`, or undefined
 * where no row matches. Shared with the invitation mint, which refuses on the
 * same console state. */
export function createErrorResponse(error: unknown): Response | undefined {
  const answer = createErrorAnswer(error);
  if (answer === undefined) return undefined;
  return answer.body === undefined
    ? jobEmptyResponse(answer.status)
    : jobJsonResponse(answer.body, answer.status);
}

/**
 * `POST /api/jobs` -- create and start an exchange job from a typed intent.
 *
 * Feature-gated. The request body is a JSON {@link JobCreateIntent},
 * discriminated on `mode` (a missing `mode` defaults to `exchange` for the
 * merged client), then on `channel` (filedrop | sftp, and webrtc on an
 * exchange): an `exchange` intent contains validated linkage terms, a shared
 * secret, and exactly one input source; a `zeroSetup` intent contains neither
 * terms nor secret (both parties infer terms from their files), only an input
 * source and bounded tuning. The server generates the job id. An exchange
 * composes no config or key file: it runs `alcove exchange` over the working
 * folder's `alcove.yaml` and `.alcove.key`, which an acceptance first has
 * `alcove accept` write. A zero-setup drives the literal
 * positional CLI form with the connection on argv (server URL plus `--server-*`
 * flags) and no config, key, or `--save`. Either way no client string reaches
 * argv or a file path. A create answers `201` {@link CreatedJob}.
 *
 * The console facilitates one exchange at a time: while an exchange occupies the
 * single slot, a second create is a 409 containing `{ id }` -- the occupying
 * exchange's id -- until the current exchange is deleted. The browser re-attaches
 * to that id rather than dead-ending on the "already running" alert.
 *
 * The body is read under a byte cap ({@link MAX_JOB_BODY_BYTES}) streamed off the
 * request without trusting `Content-Length`, so an oversized body is a 413 (and
 * an unparseable one a 400) before schema validation runs.
 *
 * The unavailable rejection is EMPTY-bodied: an sftp intent with no connection
 * authored, a webrtc intent with no coordination server authored, a filedrop
 * intent with no rendezvous directory, a filedrop intent
 * a split-provisioned console cannot run without retain mode, and a signing
 * identity location naming nothing in the secrets mount are each 400. The busy
 * rejection is a 409 containing only the occupying exchange's id (nothing else about
 * it), disclosed to the same-origin operator on their own loopback console.
 *
 * Some rejections hold a `{ "reason": "<token>" }` body, each a fixed token
 * and nothing else, no path, no mount name: each is about console state
 * rather than the intent, so the browser cannot otherwise say what to fix.
 * Which error answers which token, and the one on a 500 rather than a 400:
 * docs/spec/SERVER_JOB_API.md, Endpoints, `POST /api/jobs`.
 *
 * A schema-valid intent whose allowed relays core refuses for the working
 * folder's `alcove.yaml`, or an sftp acceptance whose authored remote
 * directory, host or port cannot be given to `alcove accept`, is a 400
 * `{ "error" }` stating why, as is an acceptance where core refuses the
 * `alcove.yaml` that `alcove accept` wrote, which stays in the working folder
 * with its key file. Refused acceptance choices answer the
 * `acceptance-choices-refused` token instead.
 */
export const route = defineJobRoute({
  path: "/api/jobs",
  handlers: {
    POST: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;

      const bodyResult = await readJobRequestBody(request, MAX_JOB_BODY_BYTES);
      if (bodyResult.kind === "too-large") return jobEmptyResponse(413);
      if (bodyResult.kind === "invalid") return jobEmptyResponse(400);

      const parsed = jobCreateIntentSchema.safeParse(bodyResult.value);
      if (!parsed.success) return jobEmptyResponse(400);

      let created: CreatedJob;
      try {
        created = await gate.manager.createJobWithFilesKept(parsed.data);
      } catch (error) {
        // Workdir creation or an input write failed (the manager has already
        // freed the slot); no internal detail crosses the boundary.
        return createErrorResponse(error) ?? jobEmptyResponse(500);
      }
      return jobJsonResponse(created, 201);
    },
  },
});
