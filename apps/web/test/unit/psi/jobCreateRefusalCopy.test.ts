import { describe, expect, test } from "vitest";

import {
  JobApiRequestError,
  createFetchJobApiClient,
} from "@psi/jobClient/serverJobExchangeDriver";
import { failureFor } from "@exchange/runFailure";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import type { JobInputSource } from "@psi/jobClient/serverJobExchangeDriver";

const WORK_FILE: JobInputSource = { kind: "workFile", name: "clients.csv" };

describe("a refused job create", () => {
  test("an unknown token from a newer console gets the generic refusal copy", async () => {
    const refusedCreate = async (
      body: string | null,
    ): Promise<JobApiRequestError> => {
      const thrown: unknown = await createFetchJobApiClient(() =>
        Promise.resolve(new Response(body, { status: 400 })),
      )
        .createJob(
          {
            channel: "filedrop",
            side: "inviter",
            linkageTerms: getDefaultLinkageTerms("test-org"),
            sharedSecret: "A".repeat(43),
            inputCsv: "x\n",
            eventStream: true,
          },
          new AbortController().signal,
        )
        .catch((error: unknown) => error);
      if (!(thrown instanceof JobApiRequestError))
        throw new Error("the create was not refused");
      return thrown;
    };

    const unknown = await refusedCreate(
      JSON.stringify({ reason: "a-token-from-a-newer-console" }),
    );
    expect(unknown.refusalReason).toBeUndefined();
    const empty = await refusedCreate(null);
    const unknownFailure = failureFor("config", unknown, {
      inputSource: WORK_FILE,
    });
    expect(unknownFailure.title).toBe(
      "The console could not start this exchange",
    );
    expect(unknownFailure).toEqual(
      failureFor("config", empty, { inputSource: WORK_FILE }),
    );
  });
});
