import { describe, expect, test } from "vitest";

import { CONFIG_SHOW_OUTPUT_VERSION } from "@alcove/cli-contract";

import { fetchWorkingFolderSettings } from "@psi/jobClient/workingFolderSettingsClient";

import type { ConfigShowSetting } from "@alcove/cli-contract";

// The browser's read of the working folder's alcove.yaml as `alcove config
// show --json` lists it. It fails toward `unavailable`, which the page treats
// as no answer.

/** Settings as `alcove config show --json` printed them over an `alcove
 * init` template naming an sftp server. */
const SETTINGS: Array<ConfigShowSetting> = [
  { key: "format_version", source: "file", value: 1 },
  { key: "connection.channel", source: "file", value: "sftp" },
  { key: "connection.server.host", source: "file", value: "kept.example" },
  { key: "connection.server.port", source: "file", value: 22 },
  {
    key: "linkage_terms.identity",
    source: "file",
    value: "REPLACE_WITH_YOUR_IDENTITY",
    problems: ["placeholder"],
  },
  { key: "connection.server.password", source: "default", secret: "absent" },
  { key: "csv_delimiter", source: "default" },
];

function answering(
  status: number,
  body: unknown,
): { fetchImpl: typeof fetch; urls: Array<string> } {
  const urls: Array<string> = [];
  const fetchImpl = ((url: string) => {
    urls.push(url);
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
      }),
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, urls };
}

describe("fetchWorkingFolderSettings", () => {
  test("a folder holding no alcove.yaml reads as absent", async () => {
    const { fetchImpl, urls } = answering(200, { present: false });
    expect(await fetchWorkingFolderSettings(fetchImpl)).toEqual({
      kind: "absent",
    });
    expect(urls).toEqual(["/api/jobs/config/show"]);
  });

  test("the CLI's settings are passed on as listed", async () => {
    const { fetchImpl } = answering(200, {
      present: true,
      version: CONFIG_SHOW_OUTPUT_VERSION,
      settings: SETTINGS,
    });
    expect(await fetchWorkingFolderSettings(fetchImpl)).toEqual({
      kind: "shown",
      settings: SETTINGS,
    });
  });

  test("a refusal keeps the console's sentence and the CLI's reason", async () => {
    const { fetchImpl } = answering(400, {
      error: "alcove config show could not read it.",
      cliMessage: "the CLI last wrote on stderr: bad key",
    });
    expect(await fetchWorkingFolderSettings(fetchImpl)).toEqual({
      kind: "refused",
      error: "alcove config show could not read it.",
      cliMessage: "the CLI last wrote on stderr: bad key",
    });
  });

  test("a refusal with no body still reads as refused", async () => {
    const { fetchImpl } = answering(400, undefined);
    const answer = await fetchWorkingFolderSettings(fetchImpl);
    expect(answer.kind).toBe("refused");
    expect(answer).toHaveProperty("cliMessage", null);
  });

  test.each<[string, number, unknown]>([
    ["a 500", 500, undefined],
    ["a body that is not an object", 200, ["settings"]],
    [
      "another version",
      200,
      {
        present: true,
        version: CONFIG_SHOW_OUTPUT_VERSION + 1,
        settings: SETTINGS,
      },
    ],
    [
      "a setting of an unknown source",
      200,
      {
        present: true,
        version: CONFIG_SHOW_OUTPUT_VERSION,
        settings: [{ key: "csv_delimiter", source: "guess" }],
      },
    ],
    [
      "a setting of an unknown problem",
      200,
      {
        present: true,
        version: CONFIG_SHOW_OUTPUT_VERSION,
        settings: [
          { key: "a", source: "file", value: 1, problems: ["unknown"] },
        ],
      },
    ],
    [
      "a secret other than present or absent",
      200,
      {
        present: true,
        version: CONFIG_SHOW_OUTPUT_VERSION,
        settings: [{ key: "a", source: "file", secret: "hunter2" }],
      },
    ],
  ])("%s reads as unavailable", async (_case, status, body) => {
    const { fetchImpl } = answering(status, body);
    expect(await fetchWorkingFolderSettings(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });

  test("a fetch that throws reads as unavailable", async () => {
    const fetchImpl = (() =>
      Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    expect(await fetchWorkingFolderSettings(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });
});
