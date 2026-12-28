/**
 * What both apps' create screens take from the steps: whether their terms can
 * be sent, the settings an invitation takes from them, and what the partner is
 * told of the run's file handling, in the invitation and in the accept kit.
 */

import {
  draftAllowedBlankColumns,
  reviewValidation,
  spineProblems,
} from "@psi/inviterModel";
import { invitationDeclaresRetainedFiles } from "@psi/invitation";

import { alcoveVersion } from "@utils/clientConfig";

import { triggerBlobDownload } from "@components/blobDownload";

import { acceptKitFileName, buildAcceptKit } from "./acceptKit";

import type { AcceptKitEndpoint, AcceptKitExchange } from "./acceptKit";
import type {
  ConnectionEndpointRequest,
  InviterSettingsInput,
} from "@psi/invitation";
import type { InviterEditor } from "@psi/inviterEditor";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { SpineProblem } from "@psi/inviterModel";

/** The file an invitation is made over: the browser's, read again as the
 * invitation is made, or the console's by the columns it profiled. */
export type InvitationFile =
  { file: File } | { profiledColumns: Array<string> };

/**
 * Whether the steps' terms hold the create. The Create button is disabled on
 * any open problem; the start asks again because `spineProblems` covers the
 * identifier conflict and `coverageProblems` a field no row fills, neither of
 * which `canGenerate` alone captures.
 */
export function termsHoldCreate(
  editor: InviterEditor,
  coverageProblems: ReadonlyArray<SpineProblem>,
): boolean {
  return (
    spineProblems(editor).length > 0 ||
    coverageProblems.length > 0 ||
    !reviewValidation(editor).canGenerate
  );
}

/** The settings of the steps, the terms and connection apart, that an
 * invitation is made from. */
export function stepsSettings(
  editor: InviterEditor,
  file: InvitationFile,
  csvDelimiter: string | undefined,
): Omit<InviterSettingsInput, "allowedRelays"> {
  const allowedBlankColumns = draftAllowedBlankColumns(editor.draft);
  return {
    inviterName: editor.draft.identity,
    ...file,
    includeOwnColumns: editor.draft.includeOwnColumns ?? "none",
    includeMatchingKey: editor.draft.includeMatchingKey === true,
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
  };
}

/**
 * What the partner is told of the run's file handling: `retainsFiles`, which
 * the invitation declares, and the accept kit's exchange, undefined where the
 * run has no `kitEndpoint` to print. Both state the one retain mode, derived by
 * the rule the mint applies: the options the run itself holds, or a
 * `connectionEndpoint` that always keeps its files. With no endpoint nothing is
 * declared. The lockless rendezvous is read from the run's options too, which
 * hold it wherever retain mode implies it, rather than from the raw toggles.
 */
export function partnerFileHandling({
  connectionEndpoint,
  kitEndpoint,
  runOptions,
}: {
  connectionEndpoint: ConnectionEndpointRequest | undefined;
  kitEndpoint: AcceptKitEndpoint | undefined;
  runOptions: JobExchangeOptions | undefined;
}): {
  retainsFiles: boolean;
  acceptKitExchange: AcceptKitExchange | undefined;
} {
  const retainsFiles = invitationDeclaresRetainedFiles({
    connectionEndpoint,
    retainsFiles:
      connectionEndpoint !== undefined && runOptions?.retainFiles === true,
  });
  return {
    retainsFiles,
    acceptKitExchange:
      kitEndpoint === undefined
        ? undefined
        : {
            endpoint: kitEndpoint,
            retainFiles: retainsFiles,
            locklessRendezvous: runOptions?.locklessRendezvous === true,
          },
  };
}

/**
 * Save the partner's accept kit to disk. The sheet is composed from the minted
 * `exchange` and this build's own release version alone: it contains no secret,
 * no invitation token (the partner saves their own copy in the file the accept
 * command names), and nothing else from this machine. The retain-mode flag
 * selects fixed text and a fixed command flag rather than reaching the sheet as
 * a value.
 */
export function downloadAcceptKit(exchange: AcceptKitExchange): void {
  triggerBlobDownload(
    acceptKitFileName(new Date()),
    buildAcceptKit({ ...exchange, version: alcoveVersion() }),
    "text/plain",
  );
}
