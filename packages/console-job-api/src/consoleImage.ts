import type { ImageRegistry } from "@alcove/printed-run-commands/alcoveImage";

/**
 * The image the console runs, as `GET /api/jobs/image` reports it: the registry
 * its start command says it came from and, where that names one, its digest.
 * Contract: docs/spec/SERVER_JOB_HANDOFF.md, "The console's image".
 */
export interface ConsoleImage {
  registry: ImageRegistry;
  digest?: string;
}
