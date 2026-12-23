import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_BOUND,
  DEPLOYED,
  OTHER,
  TIP,
  describeOnScriptHost,
  expectFullRun,
  expectSteps,
  fullRun,
  host,
  installs,
  outcome,
  removeFixtureDirs,
} from "./lib/hostPullFixture.mjs";

// pull.sh's installs, their rollback, and the trees it keeps, against a fixture
// host (lib/hostPullFixture.mjs).

afterEach(removeFixtureDirs);

describeOnScriptHost("pull.sh", () => {
  describe("when the tip's installs fail", () => {
    // The calls a run makes up to the step that failed at the tip.
    const upTo = (h, failed) => {
      const steps = fullRun(h);
      return steps.slice(
        0,
        steps.findIndex((step) => step === `${failed} trees/${TIP}`) + 1,
      );
    };

    it.each([
      ["broker-install", "infra/broker/install.sh failed"],
      ["relay-install", "infra/relay/install.sh or its verify.sh failed"],
      ["verify", "infra/relay/install.sh or its verify.sh failed"],
    ])(
      "rolls back after a failed %s: the deployed commit's tree, both installs, and the tip's tree removed",
      (failed, reason) => {
        const h = host();
        h.set(`fail-${failed}-${TIP}`);
        const r = outcome(h, "rolled-back", 1);
        expect(r.record).toMatchObject({
          deployed_commit: DEPLOYED,
          linked_commit: DEPLOYED,
          main_commit: TIP,
          reason: `${reason} at ${TIP}; rolled back to ${DEPLOYED}`,
        });
        expectSteps(r.calls, [...upTo(h, failed), ...installs(DEPLOYED)]);
        expect(h.link()).toBe(`trees/${DEPLOYED}`);
        expect(h.marker()).toBe(`${DEPLOYED}\n`);
        expect(h.trees()).toEqual([DEPLOYED]);
        expect(h.created()).toEqual([]);
      },
    );

    it("cuts off an install script that hangs and rolls back", () => {
      const h = host();
      h.env.ALCOVE_HOST_PULL_INSTALL_TIMEOUT = "1";
      h.set(`hang-relay-install-${TIP}`);
      const r = outcome(h, "rolled-back", 1);
      expect(r.record.reason).toBe(
        `infra/relay/install.sh or its verify.sh failed at ${TIP}; rolled back to ${DEPLOYED}`,
      );
      expect(h.link()).toBe(`trees/${DEPLOYED}`);
      expect(h.trees()).toEqual([DEPLOYED]);
    });

    it.each([
      ["the host's timeout", false],
      ["a timeout whose signals reach the script alone", true],
    ])(
      "kills an install script that ignores TERM, and its children, under %s, and rolls back",
      (_label, scriptOnlyKill) => {
        const h = host();
        h.env.ALCOVE_HOST_PULL_INSTALL_TIMEOUT = "1";
        h.env.ALCOVE_HOST_PULL_KILL_AFTER = "1";
        h.set(`deaf-relay-install-${TIP}`);
        if (scriptOnlyKill) h.set("script-only-kill");
        const started = Date.now();
        outcome(h, "rolled-back", 1);
        expect(Date.now() - started).toBeLessThan(20000);
        expect(h.link()).toBe(`trees/${DEPLOYED}`);
      },
    );

    it.each([
      ["unset", undefined, DEFAULT_BOUND],
      ["0", "0", DEFAULT_BOUND],
      ["abc", "abc", DEFAULT_BOUND],
      ["larger than the default", String(DEFAULT_BOUND + 1), DEFAULT_BOUND],
      ["a smaller positive integer", "7", 7],
    ])("reads the install bound override %s", (_label, value, expected) => {
      const h = host();
      if (value !== undefined) h.env.ALCOVE_HOST_PULL_INSTALL_TIMEOUT = value;
      outcome(h, "updated", 0);
      const bounds = readFileSync(join(h.root, "timeouts"), "utf8")
        .split("\n")
        .filter((l) => l.includes("install.sh"));
      expect(bounds).toHaveLength(2);
      for (const line of bounds) {
        expect(line).toMatch(new RegExp(`^-k 30 ${expected} `));
      }
    });

    it("records rollback-failed when the deployed commit's installs fail too, and touches nothing further", () => {
      const h = host();
      h.set(`fail-broker-install-${TIP}`);
      h.set(`fail-relay-install-${DEPLOYED}`);
      const r = outcome(h, "rollback-failed", 1);
      expect(r.record).toMatchObject({
        deployed_commit: DEPLOYED,
        linked_commit: DEPLOYED,
        main_commit: TIP,
        reason:
          `infra/broker/install.sh failed at ${TIP}; rolling back to ${DEPLOYED}` +
          ` failed: infra/relay/install.sh or its verify.sh failed at ${DEPLOYED}`,
      });
      expectSteps(r.calls, [
        ...upTo(h, "broker-install"),
        ...installs(DEPLOYED).slice(0, 3),
      ]);
      expect(h.marker()).toBe(`${DEPLOYED}\n`);
      expect(h.trees()).toEqual([TIP, DEPLOYED]);
      expect(h.created()).toEqual([TIP]);
    });

    it.each([
      [
        "the deployed marker is absent",
        (h) => h.unset("var/lib/alcove-host-pull/deployed"),
        "names no commit other than",
        "",
      ],
      [
        "the deployed marker names the tip",
        (h) => h.set("var/lib/alcove-host-pull/deployed", `${TIP}\n`),
        "names no commit other than",
        TIP,
      ],
      [
        "the marked commit has no tree",
        (h) => h.set("var/lib/alcove-host-pull/deployed", `${OTHER}\n`),
        `${OTHER}, the deployed commit's tree, is missing`,
        OTHER,
      ],
      [
        "the marked commit's tree is a link",
        (h) => {
          h.set("var/lib/alcove-host-pull/deployed", `${OTHER}\n`);
          symlinkSync(DEPLOYED, join(h.broker, "trees", OTHER));
        },
        `${OTHER}, the deployed commit's tree, is missing`,
        OTHER,
      ],
    ])(
      "does not roll back when %s, and leaves the tip linked",
      (_, make, reason, marked) => {
        const h = host();
        make(h);
        h.set(`fail-relay-install-${TIP}`);
        const r = outcome(h, "failed", 1);
        expect(r.record).toMatchObject({
          deployed_commit: marked,
          linked_commit: TIP,
        });
        expect(r.record.reason).toContain(
          `infra/relay/install.sh or its verify.sh failed at ${TIP}; `,
        );
        expect(r.record.reason).toContain(reason);
        expectSteps(r.calls, upTo(h, "verify").slice(0, -1));
        expect(h.link()).toBe(`trees/${TIP}`);
        expect(h.trees()).toContain(TIP);
        expect(h.trees()).toContain(DEPLOYED);
      },
    );

    it("tries the tip again on the next run, and updates once its installs pass", () => {
      const h = host();
      h.set(`fail-verify-${TIP}`);
      outcome(h, "rolled-back", 1);
      const again = outcome(h, "rolled-back", 1);
      expectSteps(again.calls, [...upTo(h, "verify"), ...installs(DEPLOYED)]);

      h.unset(`fail-verify-${TIP}`);
      const passed = outcome(h, "updated", 0);
      expectFullRun(h, passed.calls);
      expect(h.marker()).toBe(`${TIP}\n`);
      expect(h.trees()).toEqual([TIP, DEPLOYED]);
    });
  });

  describe("across the two archive forms", () => {
    const NEXT = "1".repeat(40);
    const isHostTree = (h, commit) =>
      existsSync(join(h.broker, "trees", commit, "services/broker.mjs"));
    const isCheckout = (h, commit) =>
      existsSync(join(h.broker, "trees", commit, "packages/core/dist"));

    it("rolls back from a host tree to core's build, then takes the host tree", () => {
      const h = host();
      h.publish(NEXT);
      outcome(h, "updated", 0);
      expect(isCheckout(h, NEXT)).toBe(true);

      h.publish(TIP, "host-tree");
      h.set(`fail-verify-${TIP}`);
      const r = outcome(h, "rolled-back", 1);
      expectSteps(r.calls, [...fullRun(h, "host-tree"), ...installs(NEXT)]);
      expect(h.link()).toBe(`trees/${NEXT}`);
      expect(h.marker()).toBe(`${NEXT}\n`);
      expect(h.trees()).toEqual([NEXT, DEPLOYED]);
      expect(isCheckout(h, NEXT)).toBe(true);

      h.unset(`fail-verify-${TIP}`);
      expectFullRun(h, outcome(h, "updated", 0).calls, "host-tree");
      expect(h.link()).toBe(`trees/${TIP}`);
      expect(isHostTree(h, TIP)).toBe(true);
    });

    it("rolls back from core's build to a host tree, then takes core's build", () => {
      const h = host();
      h.publish(NEXT, "host-tree");
      outcome(h, "updated", 0);

      h.publish(TIP);
      h.set(`fail-verify-${TIP}`);
      const r = outcome(h, "rolled-back", 1);
      expectSteps(r.calls, [...fullRun(h), ...installs(NEXT)]);
      expect(h.link()).toBe(`trees/${NEXT}`);
      expect(h.marker()).toBe(`${NEXT}\n`);
      expect(isHostTree(h, NEXT)).toBe(true);
      expect(h.trees()).toEqual([NEXT, DEPLOYED]);

      h.unset(`fail-verify-${TIP}`);
      expectFullRun(h, outcome(h, "updated", 0).calls);
      expect(isCheckout(h, TIP)).toBe(true);
    });

    it("removes trees of either form it created, keeping the newest two", () => {
      const h = host();
      const commits = ["1", "2", "3", "4"].map((digit) => digit.repeat(40));
      commits.forEach((commit, index) => {
        h.publish(commit, index % 2 === 0 ? "host-tree" : "core");
        outcome(h, "updated", 0);
      });
      expect(h.trees()).toEqual([...commits.slice(2), DEPLOYED]);
      expect(h.created()).toEqual(commits.slice(2));
    });
  });

  describe("the trees it keeps", () => {
    const C1 = "1".repeat(40);
    const C2 = "2".repeat(40);
    const C3 = "3".repeat(40);
    const update = (h, commit) => {
      h.publish(commit);
      const r = outcome(h, "updated", 0);
      expect(h.link()).toBe(`trees/${commit}`);
      expect(h.marker()).toBe(`${commit}\n`);
      return r;
    };

    it("keeps exactly the deployed tree and the one before it over three updates", () => {
      const h = host();
      h.listCreated([DEPLOYED]);
      update(h, C1);
      expect(h.trees()).toEqual([C1, DEPLOYED]);
      const r = update(h, C2);
      expect(r.stderr).toContain(
        `removed ${join(h.broker, "trees", DEPLOYED)}`,
      );
      expect(h.trees()).toEqual([C1, C2]);
      update(h, C3);
      expect(h.trees()).toEqual([C2, C3]);
      expect(h.created()).toEqual([C2, C3]);
    });

    it("never removes a tree it did not create", () => {
      const h = host();
      update(h, C1);
      update(h, C2);
      update(h, C3);
      expect(h.trees()).toEqual([C2, C3, DEPLOYED]);
      expect(h.created()).toEqual([C2, C3]);
    });

    it("acts only on whole commits in its record, never on a path or pattern", () => {
      const h = host();
      const beside = join(h.broker, "beside");
      mkdirSync(beside);
      mkdirSync(join(h.broker, "trees", OTHER));
      h.listCreated(["../beside", "*", "", ".", OTHER.slice(1), "/"]);
      update(h, C1);
      update(h, C2);
      update(h, C3);
      expect(existsSync(beside)).toBe(true);
      expect(h.trees()).toEqual([C2, C3, OTHER, DEPLOYED].sort());
    });

    it("keeps the tree a rollback returned to, and removes the one before it", () => {
      const h = host();
      update(h, C1);
      update(h, C2);
      h.publish(C3);
      h.set(`fail-broker-install-${C3}`);
      const r = outcome(h, "rolled-back", 1);
      expect(r.record.linked_commit).toBe(C2);
      expect(h.trees()).toEqual([C2, DEPLOYED]);
      expect(h.created()).toEqual([C2]);
    });

    it("never has more than two pull-created trees on disk, over updates and failed runs", () => {
      const h = host();
      const C4 = "4".repeat(40);
      h.listCreated([DEPLOYED]);
      update(h, C1);
      update(h, C2);
      h.publish(C3);
      h.set(`fail-broker-install-${C3}`);
      h.set(`fail-broker-install-${C2}`);
      outcome(h, "rollback-failed", 1);
      expect(h.trees()).toEqual([C2, C3]);
      h.unset(`fail-broker-install-${C3}`);
      h.unset(`fail-broker-install-${C2}`);
      update(h, C3);
      h.publish(C4);
      h.set(`fail-verify-${C4}`);
      outcome(h, "rolled-back", 1);
      expect(h.trees()).toEqual([C3]);
      expect(h.peakTrees()).toBeLessThanOrEqual(2);
    });
  });
});
