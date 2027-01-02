import { expect, test } from "vitest";

import { PEERJS_CHUNK_MTU } from "@alcove/connection/webrtcOutboundBound";

import { framedTransport } from "../src/framedTransport.ts";

/** A framed transport whose window is `open` or waits until `openWindow`. */
function framed(windowOpen: boolean) {
  const state = { windowOpen, sendable: true, sent: 0 };
  const waiting: Array<() => void> = [];
  const { hooks } = framedTransport(
    {
      deliver: () => {},
      fail: () => {},
      finish: () => {},
      inboundProgress: () => {},
    },
    {
      send: () => {
        state.sent += 1;
      },
      sendable: () => state.sendable,
      waitForWindow: () =>
        state.windowOpen
          ? undefined
          : new Promise<void>((resolve) => waiting.push(resolve)),
      onInboundClose: () => {},
    },
  );
  return {
    state,
    hooks,
    /** Lets one waiting datagram go. */
    openWindow: async () => {
      waiting.shift()?.();
      await nextTurn();
    },
  };
}

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

const LARGE = new Uint8Array(PEERJS_CHUNK_MTU * 3);

test("a frame of which nothing was handed over cannot have arrived once the transport takes no more", async () => {
  const { state, hooks, openWindow } = framed(false);
  const sending = hooks.send(LARGE).catch(() => {});
  await nextTurn();
  expect(state.sent).toBe(0);
  state.sendable = false;
  expect(hooks.failedSendMayHaveArrived()).toBe(false);
  await openWindow();
  await sending;
  expect(hooks.failedSendMayHaveArrived()).toBe(false);
});

test("a queued frame may still arrive while the transport takes more", async () => {
  const { state, hooks } = framed(false);
  void hooks.send(LARGE).catch(() => {});
  await nextTurn();
  expect(state.sent).toBe(0);
  expect(hooks.failedSendMayHaveArrived()).toBe(true);
});

test("a frame cut after one datagram may have arrived", async () => {
  const { state, hooks, openWindow } = framed(false);
  const sending = hooks.send(LARGE).catch(() => {});
  await nextTurn();
  await openWindow();
  expect(state.sent).toBe(1);
  state.sendable = false;
  expect(hooks.failedSendMayHaveArrived()).toBe(true);
  await openWindow();
  await sending;
  expect(hooks.failedSendMayHaveArrived()).toBe(true);
});

test("a frame cut in part may have arrived though another is queued behind it", async () => {
  const { state, hooks, openWindow } = framed(false);
  void hooks.send(LARGE).catch(() => {});
  void hooks.send(LARGE).catch(() => {});
  await nextTurn();
  await openWindow();
  expect(state.sent).toBe(1);
  state.sendable = false;
  expect(hooks.failedSendMayHaveArrived()).toBe(true);
});

test("the frames before it do not count toward a frame sent once they had gone", async () => {
  const { state, hooks } = framed(true);
  await hooks.send(LARGE);
  expect(state.sent).toBeGreaterThan(1);
  state.windowOpen = false;
  void hooks.send(LARGE).catch(() => {});
  await nextTurn();
  state.sendable = false;
  expect(hooks.failedSendMayHaveArrived()).toBe(false);
});
