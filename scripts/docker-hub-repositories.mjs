#!/usr/bin/env node
// Checks that each Docker Hub repository a release copies to exists and is
// public, by reading it from Docker Hub's API with no credentials. The
// maintainer creates each one by hand (docs/RELEASES.md, The Docker Hub copy).
// Run by image_smoke.yaml on a release pull request, before the tag. The
// repositories are the ones release-read-back.mjs reads after the release.
//
// Usage: docker-hub-repositories.mjs
//
// What it cannot see: whether the release's token can push to a repository.
// Docker Hub gives one answer for a private repository and a missing one.

import { fileURLToPath } from "node:url";

import { RELEASE_ARTIFACTS } from "./release-read-back.mjs";

const REQUEST_TIMEOUT_MS = 30_000;
const DOCKER_HUB = "docker.io/";

/** Each Docker Hub repository a release copies to, as `namespace/name`. */
export const DOCKER_HUB_REPOSITORIES = [
  ...new Set(
    RELEASE_ARTIFACTS.flatMap(({ repositories }) => repositories)
      .filter((repository) => repository.startsWith(DOCKER_HUB))
      .map((repository) => repository.slice(DOCKER_HUB.length)),
  ),
];

/**
 * What is wrong with one repository and what to do about it, or null when it
 * exists and is public.
 */
export async function repositoryProblem(repository, fetchImpl = fetch) {
  const [namespace, name] = repository.split("/");
  const unread = (reason) =>
    `Could not read ${DOCKER_HUB}${repository} from Docker Hub: ${reason}. Re-run this job.`;
  let response;
  let body;
  try {
    response = await fetchImpl(
      `https://hub.docker.com/v2/namespaces/${namespace}/repositories/${name}/`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    if (response.ok) body = await response.json();
  } catch (error) {
    return unread(error.cause?.message ?? error.message);
  }
  if ([401, 403, 404].includes(response.status) || body?.is_private === true) {
    return `${DOCKER_HUB}${repository} does not exist or is not public. On hub.docker.com, create the repository ${name} in the ${namespace} organization with public visibility, or make it public if it is there, then re-run this job. See docs/RELEASES.md, The Docker Hub copy.`;
  }
  if (!response.ok) return unread(`it answered ${response.status}`);
  if (body?.is_private !== false) {
    return unread("its answer does not say whether the repository is public");
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const repository of DOCKER_HUB_REPOSITORIES) {
    const problem = await repositoryProblem(repository);
    if (problem === null) {
      console.log(`${DOCKER_HUB}${repository} exists and is public`);
    } else {
      console.error(`::error::${problem}`);
      process.exitCode = 1;
    }
  }
}
