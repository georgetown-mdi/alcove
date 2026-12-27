import { describe, expect, test } from "vitest";

import {
  APPLIANCE_FILE_ASSURANCE,
  HOSTED_FILE_ASSURANCE,
} from "@exchange/fileAssurance";
import { parseClientConfig } from "@utils/clientConfig";

describe("HOSTED_FILE_ASSURANCE", () => {
  test("is the exact copy the hosted deployment states", () => {
    expect(HOSTED_FILE_ASSURANCE).toBe(
      "Your file is never uploaded to our servers. What is sent to your partner is encrypted first.",
    );
  });
});

describe("APPLIANCE_FILE_ASSURANCE", () => {
  test("is the truthful console copy for a mounted-directory intake", () => {
    expect(APPLIANCE_FILE_ASSURANCE).toBe(
      "Files are read from your working folder on this console; your browser does not upload them.",
    );
  });
});

describe("DEPLOYMENT_PROFILE default", () => {
  test("defaults to hosted: a deployment must opt in to the console", () => {
    expect(parseClientConfig({}).DEPLOYMENT_PROFILE).toBe("hosted");
  });

  test("accepts the console profile", () => {
    expect(
      parseClientConfig({ DEPLOYMENT_PROFILE: "console" }).DEPLOYMENT_PROFILE,
    ).toBe("console");
  });
});
