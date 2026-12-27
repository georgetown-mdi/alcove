import { afterEach, describe, expect, test, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Route as AcceptRoute } from "../../../src/routes/accept.tsx";
import { Route as DirectRoute } from "../../../src/routes/direct.tsx";
import { Route as ExchangeRoute } from "../../../src/routes/exchange.tsx";
import { Route as IndexRoute } from "../../../src/routes/index.tsx";
import { Route as QuickRoute } from "../../../src/routes/quick.tsx";
import { Route as VerifyRoute } from "../../../src/routes/verify.tsx";

import type { AsyncRouteComponent } from "@tanstack/react-router";

// Each screen renders its own name.
vi.mock("@console/ConsoleAcceptorScreen", () => ({
  ConsoleAcceptorScreen: () => "ConsoleAcceptorScreen ",
}));
vi.mock("@console/ConsoleInviterScreen", () => ({
  ConsoleInviterScreen: () => "ConsoleInviterScreen ",
}));
vi.mock("@console/ConsoleLobby", () => ({
  ConsoleLobby: () => "ConsoleLobby ",
}));
vi.mock("@console/ConsoleVerifyScreen", () => ({
  ConsoleVerifyScreen: () => "ConsoleVerifyScreen ",
}));
vi.mock("@console/DirectExchangeScreen", () => ({
  DirectExchangeScreen: () => "DirectExchangeScreen ",
}));
vi.mock("@console/RecoveredExchangePanel", () => ({
  RecoveredExchangePanel: () => "RecoveredExchangePanel ",
}));
vi.mock("@exchange/VerifyReceiptScreen", () => ({
  VerifyReceiptScreen: () => "VerifyReceiptScreen ",
}));
vi.mock("@exchange/WebAcceptorScreen", () => ({
  WebAcceptorScreen: () => "WebAcceptorScreen ",
}));
vi.mock("@exchange/WebDirectExchangeScreen", () => ({
  WebDirectExchangeScreen: () => "WebDirectExchangeScreen ",
}));
vi.mock("@exchange/WebInviterScreen", () => ({
  WebInviterScreen: () => "WebInviterScreen ",
}));
vi.mock("@exchange/WebLobby", () => ({ WebLobby: () => "WebLobby " }));
vi.mock("@recurring/SavedExchanges", () => ({
  SavedExchangesHome: () => "SavedExchangesHome ",
}));

/** The names of the screens `route` renders in the app built with `profile`. */
async function screensOf(
  route: { options: { component?: unknown } },
  profile: string | undefined,
): Promise<string> {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", profile);
  const component = route.options.component as AsyncRouteComponent<object>;
  await component.preload?.();
  return renderToStaticMarkup(createElement(component)).trim();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the screen each app's route renders", () => {
  test.each([
    {
      path: "/",
      route: IndexRoute,
      consoleApp: "RecoveredExchangePanel ConsoleLobby",
      webApp: "SavedExchangesHome",
    },
    {
      path: "/quick",
      route: QuickRoute,
      consoleApp: "ConsoleLobby",
      webApp: "WebLobby",
    },
    {
      path: "/direct",
      route: DirectRoute,
      consoleApp: "DirectExchangeScreen",
      webApp: "WebDirectExchangeScreen",
    },
    {
      path: "/verify",
      route: VerifyRoute,
      consoleApp: "ConsoleVerifyScreen",
      webApp: "VerifyReceiptScreen",
    },
    {
      path: "/exchange",
      route: ExchangeRoute,
      consoleApp: "ConsoleInviterScreen",
      webApp: "WebInviterScreen",
    },
    {
      path: "/accept",
      route: AcceptRoute,
      consoleApp: "ConsoleAcceptorScreen",
      webApp: "WebAcceptorScreen",
    },
  ])("$path", async ({ route, consoleApp, webApp }) => {
    expect(await screensOf(route, "console")).toBe(consoleApp);
    expect(await screensOf(route, "hosted")).toBe(webApp);
    expect(await screensOf(route, undefined)).toBe(webApp);
  });
});
