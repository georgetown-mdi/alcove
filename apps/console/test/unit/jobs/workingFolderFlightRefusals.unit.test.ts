import { expectTypeOf, test } from "vitest";

import type {
  WORKING_FOLDER_FLIGHT_REFUSALS,
  WorkingFolderSingleFlightKind,
} from "@jobs/jobManager";

// The typecheck decides this case; at run time it asserts nothing.
test("every child kind holding the working folder's files has its refusals", () => {
  expectTypeOf<
    Exclude<
      WorkingFolderSingleFlightKind,
      keyof typeof WORKING_FOLDER_FLIGHT_REFUSALS
    >
  >().toBeNever();
});
