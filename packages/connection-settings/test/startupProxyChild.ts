/**
 * A process for environmentProxy.test.ts to start under Node's own proxy
 * switches, which act only at startup: use the environment's proxy, then make
 * one connection with each client, each to a host name of its own.
 */

import http from "node:http";
import https from "node:https";

import { useEnvironmentProxy } from "../src/environmentProxy.ts";
import { stubNameLookup } from "./stubNameLookup.ts";

stubNameLookup();
useEnvironmentProxy();

const fetched = (url: string): Promise<unknown> =>
  fetch(url).catch(() => undefined);

const dialed = (url: string): Promise<unknown> =>
  new Promise((resolve) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", resolve, { once: true });
  });

const got = (client: typeof http | typeof https, url: string) =>
  new Promise((resolve) => {
    client.get(url, resolve).on("error", resolve);
  });

await fetched("http://fetch-http.test/");
await fetched("https://fetch-https.test/");
await dialed("ws://websocket-plain.test/");
await dialed("wss://websocket-secure.test/");
await got(http, "http://node-http.test/");
await got(https, "https://node-https.test/");
process.exit(0);
