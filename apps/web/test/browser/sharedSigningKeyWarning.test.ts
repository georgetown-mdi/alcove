/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  SHARED_SIGNING_KEY_TITLE,
  SHARED_SIGNING_KEY_UNANSWERED,
  sharedSigningKeyParagraphs,
} from "@console/sharedSigningKeyModel";
import { SharedSigningKeyWarning } from "@console/SharedSigningKeyWarning";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { ComponentProps } from "react";
import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";
import type { SigningKeyInUse } from "@psi/receiptsModel";

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

const KEY: SigningKeyInUse = { onWindows: false };
const SHARED: SharedSigningKey = { place: "workingFolder" };

/** Answers each request with `answers` in order, the last one repeating. */
function stubSharedKeys(...answers: Array<() => Response>): {
  bodies: Array<unknown>;
} {
  const bodies: Array<unknown> = [];
  vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
    const answer = answers[Math.min(bodies.length, answers.length - 1)];
    bodies.push(JSON.parse(String(init?.body)));
    return Promise.resolve(answer());
  });
  return { bodies };
}

const naming =
  (...sharedKeys: Array<SharedSigningKey>) =>
  () =>
    new Response(JSON.stringify({ sharedKeys }));

function show(props: Partial<ComponentProps<typeof SharedSigningKeyWarning>>) {
  app.render(
    createElement(SharedSigningKeyWarning, {
      sharedFolders: "console",
      signingKey: KEY,
      ...props,
    }),
  );
}

describe("SharedSigningKeyWarning", () => {
  test("says the key is shared, with nothing to confirm", async () => {
    stubSharedKeys(naming(SHARED));
    show({});
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    for (const paragraph of sharedSigningKeyParagraphs([SHARED], KEY))
      expect(app.container.textContent).toContain(paragraph);
    expect(app.container.querySelectorAll("button, input")).toHaveLength(0);
  });

  test("says nothing where no key is shared", async () => {
    const { bodies } = stubSharedKeys(naming());
    show({});
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    await flushPendingUpdates();
    expect(app.container.querySelector("[role], p")).toBeNull();
  });

  test("says it could not check where the console gives no answer", async () => {
    stubSharedKeys(() => new Response(null, { status: 500 }));
    show({});
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_UNANSWERED))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(SHARED_SIGNING_KEY_TITLE);
  });

  test("asks again once a key was made, and once another key is in use", async () => {
    const { bodies } = stubSharedKeys(naming(), naming(SHARED));
    show({});
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    show({ fingerprint: "B".repeat(42) + "A" });
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    const location = { mount: "secrets" as const, subPath: ["id.json"] };
    show({
      fingerprint: "B".repeat(42) + "A",
      signingKey: { location, onWindows: false },
    });
    await vi.waitFor(() =>
      expect(bodies).toEqual([
        { sharedFolders: "console" },
        { sharedFolders: "console" },
        { sharedFolders: "console", identityLocation: location },
      ]),
    );
  });

  test("asks again once the configuration changed, and reports the keys it names", async () => {
    stubSharedKeys(naming(SHARED), naming());
    const reports: Array<ReadonlyArray<SharedSigningKey>> = [];
    const onSharedKeysShown = (keys: ReadonlyArray<SharedSigningKey>) =>
      void reports.push(keys);
    show({ configurationGeneration: 1, onSharedKeysShown });
    const warning = page.getByText(SHARED_SIGNING_KEY_TITLE);
    await expect.element(warning).toBeInTheDocument();
    expect(reports.at(-1)).toEqual([SHARED]);
    show({ configurationGeneration: 2, onSharedKeysShown });
    await expect.element(warning).not.toBeInTheDocument();
    expect(reports.at(-1)).toEqual([]);
  });
});
