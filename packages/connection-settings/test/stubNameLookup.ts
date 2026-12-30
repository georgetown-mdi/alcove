/**
 * The name lookup of environmentProxy.test.ts and of the process it starts, in
 * place of the system's, so that no case waits on a name server.
 */

import dns from "node:dns";
import net from "node:net";

type Done = (
  error: NodeJS.ErrnoException | null,
  address?: string | dns.LookupAddress[],
  family?: number,
) => void;

/**
 * Answer every `dns.lookup`, which Node's clients and servers call, without
 * asking the system: an IP address is itself, `localhost` is 127.0.0.1, and no
 * other name is found. `asked` holds each name looked up.
 */
export function stubNameLookup(): { asked: string[]; restore: () => void } {
  const system = dns.lookup;
  const asked: string[] = [];
  const answer = (
    hostname: string,
    options: dns.LookupOptions | Done,
    callback?: Done,
  ): void => {
    const done = typeof options === "function" ? options : callback!;
    if (net.isIP(hostname) === 0) asked.push(hostname);
    const address = hostname === "localhost" ? "127.0.0.1" : hostname;
    const family = net.isIP(address);
    process.nextTick(() => {
      if (family === 0)
        done(
          Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
            code: "ENOTFOUND",
            hostname,
          }),
        );
      else if (typeof options === "object" && options.all === true)
        done(null, [{ address, family }]);
      else done(null, address, family);
    });
  };
  dns.lookup = answer as unknown as typeof dns.lookup;
  return {
    asked,
    restore: () => {
      dns.lookup = system;
    },
  };
}
