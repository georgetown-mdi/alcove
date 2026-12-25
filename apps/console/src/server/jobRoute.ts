import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { jobEmptyResponse } from "@jobs/gate";

/** The request methods a job route may declare a handler for. */
export const JOB_ROUTE_METHODS = ["GET", "POST", "PUT", "DELETE"] as const;

/** One of {@link JOB_ROUTE_METHODS}. */
export type JobRouteMethod = (typeof JOB_ROUTE_METHODS)[number];

/** What a job route handler receives: the request and its path parameters,
 * each decoded once. */
interface JobRouteContext {
  request: Request;
  params: Record<string, string>;
}

type JobRouteHandler = (
  context: JobRouteContext,
) => Response | Promise<Response>;

/** A job route's handlers, keyed by the method each answers. */
export type JobRouteHandlers = Partial<Record<JobRouteMethod, JobRouteHandler>>;

/** A job route: its path, with `$name` marking a one-segment parameter, and its
 * handlers. */
export interface JobRouteDefinition {
  path: string;
  handlers: JobRouteHandlers;
}

/** An empty `503` for a manager's refusal once it has begun its shutdown,
 * else `error` thrown again. */
function unavailableResponse(error: unknown): Response {
  if (error instanceof ConsoleShuttingDownError) return jobEmptyResponse(503);
  throw error;
}

function answeringShutdown(handler: JobRouteHandler): JobRouteHandler {
  return (context) => {
    try {
      const response = handler(context);
      return response instanceof Promise
        ? response.catch(unavailableResponse)
        : response;
    } catch (error) {
      return unavailableResponse(error);
    }
  };
}

/** Declare a job route. A handler that lets a
 * {@link ConsoleShuttingDownError} out answers an empty `503`. */
export function defineJobRoute(
  definition: JobRouteDefinition,
): JobRouteDefinition {
  // An entry that is no handler is kept as given, for compileJobRoutes to
  // refuse.
  const handlers = Object.fromEntries(
    Object.entries(definition.handlers).map(([method, handler]) => [
      method,
      typeof handler === "function" ? answeringShutdown(handler) : handler,
    ]),
  );
  return { path: definition.path, handlers };
}
