import { describe, expect, test } from "vitest";

import { InternalConsistencyError } from "@alcove/errors/errors";
import { handshakeRoleForRendezvousRole } from "../src/rendezvous.ts";
import type { RendezvousRole } from "../src/rendezvous.ts";

describe("handshakeRoleForRendezvousRole", () => {
  test("the acceptor initiates and the inviter responds", () => {
    expect(handshakeRoleForRendezvousRole("acceptor")).toBe("initiator");
    expect(handshakeRoleForRendezvousRole("inviter")).toBe("responder");
  });

  test("refuses a role outside the rendezvous roles", () => {
    expect(() =>
      handshakeRoleForRendezvousRole("starter" as RendezvousRole),
    ).toThrow(InternalConsistencyError);
  });
});
