import { fileURLToPath } from "node:url";

import { describe, it } from "vitest";

import {
  CONFIG_SETTING_TYPES,
  type ConfigDescribeOutput,
  type ConfigDescribeSetting,
  type ConfigSettingForm,
} from "../src/configDescribeOutput.ts";
import { expectSpecTableLists } from "../src/testSupport.ts";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_EVENTS.md", import.meta.url),
);

const OUTPUT_FIELDS: Record<keyof ConfigDescribeOutput, true> = {
  version: true,
  settings: true,
};

const SETTING_MEMBERS: Record<keyof ConfigDescribeSetting, true> = {
  key: true,
  types: true,
  editable: true,
  help: true,
};

const FORM_MEMBERS: Record<keyof ConfigSettingForm, true> = {
  type: true,
  minimum: true,
  maximum: true,
  minLength: true,
  maxLength: true,
  values: true,
};

describe("the CLI_EVENTS.md settings description tables", () => {
  it("lists exactly the fields ConfigDescribeOutput declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "## The settings description line",
      Object.keys(OUTPUT_FIELDS),
    );
  });

  it("lists exactly the members ConfigDescribeSetting declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### A described setting",
      Object.keys(SETTING_MEMBERS),
    );
  });

  it("lists exactly the members ConfigSettingForm declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### What a setting takes",
      Object.keys(FORM_MEMBERS),
    );
  });

  it("lists exactly the types CONFIG_SETTING_TYPES declares, each once", () => {
    expectSpecTableLists(SPEC_PATH, "### Setting types", CONFIG_SETTING_TYPES);
  });
});
