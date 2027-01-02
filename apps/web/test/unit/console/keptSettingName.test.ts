import { describe, expect, test } from "vitest";

import { SETTING_HELP } from "@alcove/party-files/settingHelp";

import { keptSettingSections } from "@console/keptSettingSections";
import { plainSettingName } from "@console/keptSettingName";

describe("the plain name beside a kept setting's key", () => {
  test.each(Object.keys(SETTING_HELP))("%s has one in words", (key) => {
    expect(plainSettingName(key)).toMatch(/^[A-Z][^_]*$/);
  });

  test("a setting with no name of its own takes the last part of its key", () => {
    expect(plainSettingName("connection.server.port")).toBe("Port");
    expect(plainSettingName("signing.some_new_setting")).toBe(
      "Some new setting",
    );
  });

  test("a setting in a list is named without its entry's number", () => {
    const [section] = keptSettingSections(
      {
        connection: [
          {
            key: "connection.turn[0].url",
            value: "turn:relay.example",
            problems: [],
          },
        ],
        terms: [],
        settings: [],
      },
      false,
    );
    expect(section.rows[0]).toMatchObject({
      key: "connection.turn[0].url",
      name: "TURN relay address",
    });
  });

  test("the terms' linkage strategy reads as the control that sets it", () => {
    expect(plainSettingName("linkage_terms.linkage_strategy")).toBe(
      "How keys are tried",
    );
  });
});
