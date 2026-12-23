import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  DOCKER_HUB_REPOSITORIES,
  repositoryProblem,
} from "./docker-hub-repositories.mjs";
import { workflowDocument } from "./lib/workflows.mjs";

// Docker Hub's answers are stood in for here; the image smoke of a release
// pull request reads the real ones.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const answering = (status, body) => async () =>
  new Response(JSON.stringify(body), { status });

describe("the repositories checked", () => {
  it("are every one the release's dockerhub job writes to", () => {
    const { env } = workflowDocument(repoRoot, ".github/workflows/release.yaml")
      .jobs.dockerhub;
    const written = Object.entries(env)
      .filter(([name]) => name.endsWith("DOCKERHUB_REPOSITORY"))
      .map(([, repository]) => repository.replace(/^docker\.io\//, ""));
    expect([...DOCKER_HUB_REPOSITORIES].sort()).toEqual(written.sort());
  });
});

describe("repositoryProblem", () => {
  it("reads the repository with no credentials, and passes a public one", async () => {
    const requests = [];
    const problem = await repositoryProblem("gumdi/alcove", (url, init) => {
      requests.push([url, init.headers]);
      return answering(200, { is_private: false })();
    });
    expect(problem).toBeNull();
    expect(requests).toEqual([
      [
        "https://hub.docker.com/v2/namespaces/gumdi/repositories/alcove/",
        undefined,
      ],
    ]);
  });

  it.each([
    ["missing", 404, { message: "object not found" }],
    ["refused", 403, {}],
    ["private", 200, { is_private: true }],
  ])(
    "names a %s repository and says to create it or make it public",
    async (_label, status, body) => {
      const problem = await repositoryProblem(
        "gumdi/alcove-chart",
        answering(status, body),
      );
      expect(problem).toContain(
        "docker.io/gumdi/alcove-chart does not exist or is not public.",
      );
      expect(problem).toContain(
        "create the repository alcove-chart in the gumdi organization",
      );
    },
  );

  it.each([
    ["an answer under the rate limit", answering(429, {}), "it answered 429"],
    [
      "an answer that states no visibility",
      answering(200, {}),
      "does not say whether the repository is public",
    ],
    [
      "a request that failed",
      async () => {
        throw new TypeError("fetch failed", {
          cause: new Error("getaddrinfo ENOTFOUND hub.docker.com"),
        });
      },
      "ENOTFOUND",
    ],
  ])(
    "does not take %s for a missing repository",
    async (_label, fetchImpl, reason) => {
      const problem = await repositoryProblem("gumdi/alcove", fetchImpl);
      expect(problem).toContain(
        "Could not read docker.io/gumdi/alcove from Docker Hub",
      );
      expect(problem).toContain(reason);
      expect(problem).toContain("Re-run this job.");
    },
  );
});
