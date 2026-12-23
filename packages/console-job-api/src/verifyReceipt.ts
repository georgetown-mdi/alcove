/**
 * The wire shape of `POST /api/jobs/verify`, shared by the route and the
 * browser's client. Contract: docs/spec/SERVER_JOB_API.md, "Verifying an
 * exchange record".
 */

import { z } from "zod";

import { MAX_FOLDER_NAME_LENGTH } from "@alcove/core/config/folderName";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

import {
  jobCsvDelimiterSchema,
  jobInputFileReferenceSchema,
} from "./intentSchemas.ts";

import type { JobInputFileReference } from "./intentSchemas.ts";

/** The files `alcove receipt verify` reads, each named by a path in the
 * working folder. */
export const VERIFY_FILE_FIELDS = [
  "record",
  "keys",
  "input",
  "result",
  "signedRecord",
  "configFile",
  "partnerTerms",
  "identityFile",
] as const;

/** One of {@link VERIFY_FILE_FIELDS}. */
export type VerifyFileField = (typeof VERIFY_FILE_FIELDS)[number];

/** A file the CLI reads from a flag rather than a positional. */
export type VerifyFlagFileField = Exclude<
  VerifyFileField,
  "record" | "input" | "result"
>;

/** The flag the verify child's argv names each flag-read file with. The page
 * labels each slot from this table too, so a label names only a flag the
 * child is given. */
export const VERIFY_FILE_FLAGS: Readonly<Record<VerifyFlagFileField, string>> =
  {
    keys: "--keys",
    signedRecord: "--signed-record",
    configFile: "--config-file",
    partnerTerms: "--partner-terms",
    identityFile: "--identity-file",
  };

/** A verify request: each file as its path segments under the working
 * folder, or the input as a file the input folder's listing offers, the
 * partner's pinned fingerprints, and the CSV delimiter. */
export interface JobVerifyRequest {
  files: Partial<Record<VerifyFileField, Array<string>>> & {
    record: Array<string>;
  };
  /** The input as a file in the input folder, in place of `files.input`. */
  inputFile?: JobInputFileReference;
  partnerFingerprints?: Array<string>;
  csvDelimiter?: string;
}

/** Path depth a verify request may name; an arbitrary working value. */
const MAX_VERIFY_PATH_SEGMENTS = 32;

/** A fingerprint is 43 characters; the CLI judges its shape. An arbitrary
 * working value above that. */
const MAX_VERIFY_FINGERPRINT_LENGTH = 128;

const verifyPathSchema = z
  .array(z.string().check(maxCodeUnits(MAX_FOLDER_NAME_LENGTH)))
  .min(1)
  .max(MAX_VERIFY_PATH_SEGMENTS);

/** The strict request body. The input, from either folder, and the result
 * are named together or not at all, as the CLI requires. */
export const jobVerifyRequestSchema: z.ZodType<JobVerifyRequest> = z
  .strictObject({
    files: z.strictObject({
      record: verifyPathSchema,
      keys: verifyPathSchema.optional(),
      input: verifyPathSchema.optional(),
      result: verifyPathSchema.optional(),
      signedRecord: verifyPathSchema.optional(),
      configFile: verifyPathSchema.optional(),
      partnerTerms: verifyPathSchema.optional(),
      identityFile: verifyPathSchema.optional(),
    }),
    inputFile: jobInputFileReferenceSchema.optional(),
    partnerFingerprints: z
      .array(z.string().check(maxCodeUnits(MAX_VERIFY_FINGERPRINT_LENGTH)))
      .max(2)
      .optional(),
    csvDelimiter: jobCsvDelimiterSchema.optional(),
  })
  .refine(
    (request) =>
      request.files.input === undefined || request.inputFile === undefined,
    { message: "files.input and inputFile are alternatives" },
  )
  .refine(
    (request) =>
      (request.files.input === undefined && request.inputFile === undefined) ===
      (request.files.result === undefined),
    { message: "the input and files.result go together" },
  );

/** How the CLI graded the artifact, from its exit code. */
export type VerifyVerdict = "verified" | "failed" | "incomplete";

/**
 * A `200` answer: `verdict` with the report the CLI printed and what it last
 * wrote on stderr; `refused` when it exited with no verdict, with that
 * message; `failed` when it could not be run or was stopped;
 * `folder-unreadable` when the working folder could not be resolved, and no
 * child ran. Each message is the cause link described on
 * `InvitationRefusedBody`, or null.
 */
export type JobVerifyResponse =
  | {
      status: "verdict";
      verdict: VerifyVerdict;
      report: string;
      cliMessage: string | null;
    }
  | { status: "refused"; cliMessage: string | null }
  | { status: "failed" | "folder-unreadable" };

/** The `400` reason for a path that names no regular file in the working
 * folder, or an `inputFile` the input folder's listing does not offer. */
export const VERIFY_FILE_NOT_IN_FOLDER_REASON = "file-not-in-folder";

/** The `400` body for a file not in its folder: the request field holding
 * it, `input` for an `inputFile`, never the path it resolved to. */
export interface VerifyFileNotInFolderBody {
  reason: typeof VERIFY_FILE_NOT_IN_FOLDER_REASON;
  field: VerifyFileField;
}

/** Whether `value` is one of {@link VERIFY_FILE_FIELDS}. */
export function isVerifyFileField(value: unknown): value is VerifyFileField {
  return (VERIFY_FILE_FIELDS as ReadonlyArray<unknown>).includes(value);
}
