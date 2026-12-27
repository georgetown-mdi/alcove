import { fileURLToPath } from "node:url";

import { describe, it } from "vitest";

import {
  CONFIG_SETTING_PROBLEMS,
  CONFIG_SETTING_SOURCES,
  type ConfigShowOutput,
  type ConfigShowSetting,
} from "../src/configShowOutput.ts";
import { expectSpecTableLists } from "../src/testSupport.ts";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_STDOUT_LINES.md", import.meta.url),
);

const OUTPUT_FIELDS: Record<keyof ConfigShowOutput, true> = {
  version: true,
  settings: true,
};

const SETTING_MEMBERS: Record<keyof ConfigShowSetting, true> = {
  key: true,
  source: true,
  value: true,
  secret: true,
  problems: true,
};

describe("the CLI_STDOUT_LINES.md configuration settings tables", () => {
  it("lists exactly the fields ConfigShowOutput declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "## The configuration settings line",
      Object.keys(OUTPUT_FIELDS),
    );
  });

  it("lists exactly the members ConfigShowSetting declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### A setting",
      Object.keys(SETTING_MEMBERS),
    );
  });

  it("lists exactly the sources CONFIG_SETTING_SOURCES declares, each once", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### Setting sources",
      CONFIG_SETTING_SOURCES,
    );
  });

  it("lists exactly the problems CONFIG_SETTING_PROBLEMS declares, each once", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### Setting problems",
      CONFIG_SETTING_PROBLEMS,
    );
  });
});
