/**
 * The wire shapes of `/api/jobs/working-folder`, shared by its routes and the
 * browser's client. Contract: docs/spec/SERVER_JOB_API.md, "Changing the
 * working folder".
 */

import { z } from "zod";

import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

/** The longest path a change may name: the longest Windows takes. */
export const MAX_WORKING_FOLDER_LENGTH = 32_767;

/** The working folder of a console on the native Windows install. */
export interface WorkingFolderReport {
  /** The folder the console works in. */
  folder: string;
  /** The folder used last, where it was not there at the console's start, which
   * then took the default folder. */
  missingFolder?: string;
}

/** What `GET /api/jobs/working-folder` answers: the report, or an empty object
 * on a console the native launcher did not start. */
export type WorkingFolderAnswer = WorkingFolderReport | Record<string, never>;

/** The body of `PUT /api/jobs/working-folder`. */
export interface WorkingFolderChangeRequest {
  /** The folder's path, as the operator pasted it or the dialog gave it. */
  folder: string;
}

/** The strict request body. */
export const workingFolderChangeRequestSchema: z.ZodType<WorkingFolderChangeRequest> =
  z.strictObject({
    folder: z.string().check(maxCodeUnits(MAX_WORKING_FOLDER_LENGTH)),
  });

/** Why a change left the console on its folder. */
export const WORKING_FOLDER_REFUSALS = [
  /** The path is not a full one. */
  "not-a-full-path",
  /** No folder this account can see is at the path. */
  "not-a-folder",
  /** The folder is, holds or is inside the console's credential folder. */
  "holds-credential-folder",
  /** The console could not start on the folder, and is back on its own. */
  "not-usable",
] as const;

/** One of {@link WORKING_FOLDER_REFUSALS}. */
export type WorkingFolderRefusal = (typeof WORKING_FOLDER_REFUSALS)[number];

/** What `PUT /api/jobs/working-folder` answers. */
export type WorkingFolderChange =
  | { status: "changed" }
  /** Another console works in the folder, at `address`. */
  | { status: "console-running"; address: string }
  | { status: "refused"; reason: WorkingFolderRefusal };

/** What `POST /api/jobs/working-folder/dialog` answers. */
export type WorkingFolderChoice =
  { status: "chosen"; folder: string } | { status: "cancelled" | "failed" };
