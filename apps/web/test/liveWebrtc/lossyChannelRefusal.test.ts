/// <reference types="@vitest/browser-playwright/context" />

import { afterAll, expect, test } from "vitest";
import { commands } from "vitest/browser";

import { dialWithUnreliableChannel } from "./browserPeer";

import type { LiveLegCliOutcome } from "./legTypes";

/**
 * A real `alcove invite` process refusing the data channel a real browser
 * PeerJS peer opens with `reliable: false`, which PeerJS opens unordered. The
 * CLI ends its run with the partner-channel cause and exit 76, the code that
 * asks for no retry. The reliable, ordered channel the app itself opens is the
 * one `liveExchange.test.ts` completes an exchange over.
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    startLossyChannelLeg: () => Promise<string>;
    lossyChannelCliOutcome: () => Promise<LiveLegCliOutcome>;
    stopLossyChannelLeg: () => Promise<void>;
  }
}

afterAll(async () => {
  await commands.stopLossyChannelLeg();
}, 60_000);

test("the CLI refuses an unordered channel from a browser PeerJS peer and exits 76", async () => {
  const invitation = await commands.startLossyChannelLeg();
  const cancelDial = new AbortController();
  const dial = await dialWithUnreliableChannel(invitation, cancelDial.signal);
  try {
    const cli = await commands.lossyChannelCliOutcome();
    expect(
      cli.killedOnDeadline,
      `the CLI party was killed on its deadline\n${cli.output}`,
    ).toBe(false);
    expect(cli.exitCode, cli.output).toBe(76);
    expect(cli.output).toContain(
      "Your partner opened a data channel that can lose or reorder messages",
    );
    expect(cli.pairs).toBeNull();

    const opened = dial.channelSettings();
    expect(opened.length).toBeGreaterThan(0);
    for (const settings of opened)
      expect(settings).toEqual({
        ordered: false,
        maxRetransmits: null,
        maxPacketLifeTime: null,
      });
  } finally {
    cancelDial.abort();
    await dial.ended;
    dial.destroy();
  }
}, 420_000);
