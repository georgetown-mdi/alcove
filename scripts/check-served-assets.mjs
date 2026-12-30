#!/usr/bin/env node
// Asks a deployed web app for every file its pages name, and fails, naming the
// address, on one that is missing, answers with a page, or has the wrong type.
// Run by served_assets_check.yaml on the site and on the demo site, after each
// upload of them by pages_deploy.yaml or release.yaml.
//
// The pages are read at DEPLOYMENT_URL, the deployment the upload made, so the
// files are that build's. The files are asked for at PUBLIC_URL, the name
// people open, because Cloudflare's cache is in front of that name alone. A
// staging deploy of the demo site has no such name, and gives its deployment's
// address as both.
//
// The pages of one build name every file under its /assets/ between them: the
// tags name what a route loads at once, and a <meta> lists the rest
// (apps/web/hosted/routeDocuments.ts). The scripts' text is not searched: the
// matching engine's holds names of files the build does not write.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { ON_DEMAND_FILES_META_NAME } from "../apps/web/src/utils/onDemandFiles.ts";
import { serviceWorkerStringArray } from "../apps/web/hosted/serviceWorkerSource.ts";

// Arbitrary working values. The workflow job, which runs this twice, has a
// limit above the longest two runs they allow for pages naming 100 files.
const WAIT_MS = 10_000;
const LIMIT_MS = 4 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const REQUESTS_AT_ONCE = 8;

const HTML = "text/html";

/** The hosts Cloudflare Pages serves a deployment of the site or of the demo
 * site at (infra/hosted/README.md). */
const DEPLOYMENT_HOST = /^[a-z0-9-]+\.(alcove-link|alcove-demo)\.pages\.dev$/;

/** The content types a file with each extension may have. A file with another
 * extension is checked only for not being a page. */
const CONTENT_TYPES = new Map([
  ["js", ["text/javascript", "application/javascript"]],
  ["css", ["text/css"]],
  ["wasm", ["application/wasm"]],
  ["webmanifest", ["application/manifest+json", "application/json"]],
  ["ico", ["image/x-icon", "image/vnd.microsoft.icon"]],
  ["png", ["image/png"]],
  ["svg", ["image/svg+xml"]],
  ["woff2", ["font/woff2"]],
]);

/**
 * The origin in an environment variable, or throws when it is not an https URL.
 * @param {string} name
 * @param {string | undefined} value
 */
export function httpsOrigin(name, value) {
  let url;
  try {
    url = new URL(value ?? "");
  } catch {
    throw new Error(`${name} is not a URL: ${JSON.stringify(value ?? "")}`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`${name} is not https: ${url.href}`);
  }
  return url.origin;
}

/**
 * The origin of a deployment, or throws when it is not one of the web app's.
 * @param {string | undefined} value
 */
export function deploymentOrigin(value) {
  const origin = httpsOrigin("DEPLOYMENT_URL", value);
  if (!DEPLOYMENT_HOST.test(new URL(origin).host)) {
    throw new Error(
      `DEPLOYMENT_URL is not a deployment of the site or the demo site: ${origin}`,
    );
  }
  return origin;
}

const attribute = (tag, name) =>
  new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag)?.[1];

/**
 * The paths of the files on its own origin that a page names, in its script,
 * link and img tags and in its list of files loaded later.
 * @param {string} html
 * @param {string} pageUrl
 */
export function namedFilePaths(html, pageUrl) {
  const references = [];
  for (const [tag, element] of html.matchAll(
    /<(script|link|img|meta)\b[^>]*>/gi,
  )) {
    if (element.toLowerCase() !== "meta") {
      references.push(attribute(tag, "src") ?? attribute(tag, "href"));
    } else if (attribute(tag, "name") === ON_DEMAND_FILES_META_NAME) {
      const names = (attribute(tag, "content") ?? "").split(" ");
      references.push(...names.filter(Boolean).map((name) => `/${name}`));
    }
  }
  const { origin } = new URL(pageUrl);
  const urls = references
    .filter(Boolean)
    .map((reference) => new URL(reference, pageUrl))
    .filter((url) => url.origin === origin);
  return [...new Set(urls.map((url) => url.pathname + url.search))];
}

async function ask(url) {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const type = response.headers.get("content-type") ?? "";
    return {
      status: response.status,
      type: type.split(";")[0].trim().toLowerCase(),
      body: await response.text(),
    };
  } catch (error) {
    const reason = error.cause?.message || error.cause?.code || error.message;
    return { failure: reason.replace(/\.$/, "") };
  }
}

/** What is wrong with any answer that is not a 200, or null for a 200. `again`
 * is set where a later answer can differ. */
function statusProblem({ failure, status }) {
  if (failure !== undefined) {
    return { text: `did not answer: ${failure}`, again: true };
  }
  if (status === 200) return null;
  return {
    text: `answered ${status}, not 200`,
    again: status === 404 || status === 429 || status >= 500,
  };
}

function pageProblem(answer) {
  const problem = statusProblem(answer);
  if (problem !== null || answer.type === HTML) return problem;
  return { text: `has content type ${answer.type || "(none)"}, not ${HTML}` };
}

function fileProblem(path, answer) {
  const problem = statusProblem(answer);
  if (problem !== null) return problem;
  if (answer.type === HTML || /^\s*<!doctype html/i.test(answer.body)) {
    // Outside /assets/ the host answers a file it does not have yet with the
    // app's page. Under /assets/ a cache can keep that page for a year.
    return {
      text: "answered with a page in place of the file",
      again: !path.startsWith("/assets/"),
    };
  }
  const { pathname } = new URL(path, "https://site.invalid");
  const types = CONTENT_TYPES.get(
    pathname.slice(pathname.lastIndexOf(".") + 1).toLowerCase(),
  );
  if (types === undefined || types.includes(answer.type)) return null;
  return {
    text: `has content type ${answer.type || "(none)"}, not ${types.join(" or ")}`,
  };
}

function missingFileProblem(answer) {
  if (answer.status === 404) return null;
  if (answer.failure !== undefined) return statusProblem(answer);
  return {
    text: `answered ${answer.status} for a file that does not exist, not 404`,
    again: true,
  };
}

/**
 * Checks a deployment, asking again while an answer can still change.
 * @param {object} options
 * @param {string} options.deploymentOrigin where the pages are read
 * @param {string} options.publicOrigin where the files are asked for
 * @param {string[]} options.pages the paths of the pages
 * @param {number} [options.waitMs] the wait before asking again
 * @param {number} [options.limitMs] how long after the start it may ask again
 * @param {(line: string) => void} [options.log]
 * @returns {Promise<{files: number, problems: string[]}>} the number of files
 * asked for, and a sentence for each wrong answer
 */
export async function checkServedAssets({
  deploymentOrigin,
  publicOrigin,
  pages,
  waitMs = WAIT_MS,
  limitMs = LIMIT_MS,
  log = console.log,
}) {
  const deadline = Date.now() + limitMs;
  let waitReported = false;

  /** Asks for each item until its answer is right, cannot change, or the time
   * is up. An item's `url` is read again for each request. */
  const settle = async (items) => {
    const answers = [];
    const wrong = [];
    for (let pending = items; ;) {
      const askAgain = [];
      for (let at = 0; at < pending.length; at += REQUESTS_AT_ONCE) {
        await Promise.all(
          pending.slice(at, at + REQUESTS_AT_ONCE).map(async (item) => {
            const url = item.url();
            const answer = await ask(url);
            const problem = item.problem(answer);
            if (problem === null) answers.push({ url, body: answer.body });
            else if (problem.again) askAgain.push({ item, url, problem });
            else wrong.push({ url, problem });
          }),
        );
      }
      if (
        askAgain.length === 0 ||
        wrong.length > 0 ||
        Date.now() + waitMs > deadline
      ) {
        const problems = [...wrong, ...askAgain].map(
          ({ url, problem }) => `${url} ${problem.text}.`,
        );
        return { answers, problems };
      }
      if (!waitReported) {
        const [{ url, problem }] = askAgain;
        log(
          `${url} ${problem.text}. Asking again every ${waitMs / 1000} s, for up to ${limitMs / 1000} s.`,
        );
        waitReported = true;
      }
      await sleep(waitMs);
      pending = askAgain.map(({ item }) => item);
    }
  };

  // Before any real file: where a missing file is answered with a page, asking
  // for a file the site does not have yet can leave that page in the cache. A
  // new name each time, so that no earlier answer is repeated.
  const missing = await settle([
    {
      url: () => `${publicOrigin}/assets/no-such-file-${randomUUID()}.js`,
      problem: missingFileProblem,
    },
  ]);
  if (missing.problems.length > 0) {
    return { files: 0, problems: missing.problems };
  }

  const read = await settle(
    pages.map((path) => ({
      url: () => `${deploymentOrigin}${path}`,
      problem: pageProblem,
    })),
  );
  const paths = new Set();
  const problems = [...read.problems];
  for (const { url, body } of read.answers) {
    const named = namedFilePaths(body, url);
    if (named.length === 0) problems.push(`${url} names no files.`);
    for (const path of named) paths.add(path);
  }

  const files = await settle(
    [...paths].map((path) => ({
      url: () => `${publicOrigin}${path}`,
      problem: (answer) => fileProblem(path, answer),
    })),
  );
  return { files: paths.size, problems: [...problems, ...files.problems] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const publicOrigin = httpsOrigin("PUBLIC_URL", process.env.PUBLIC_URL);
  const { files, problems } = await checkServedAssets({
    deploymentOrigin: deploymentOrigin(process.env.DEPLOYMENT_URL),
    publicOrigin,
    pages: serviceWorkerStringArray("SHELL_ROUTES"),
  });
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(
      "The site may show blank pages, and nothing was rolled back. Open it, then re-run this job to check again. A re-run counts only while this is the site's latest deploy; after a newer one, look at that deploy's check instead. If a file still answers with a page, clear Cloudflare's cache for its address.",
    );
    process.exit(1);
  }
  console.log(
    `${publicOrigin} serves the ${files} files its pages name, and answers 404 for a missing one.`,
  );
}
