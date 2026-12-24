import { vi } from "vitest";

/** Have `process.platform` read as `platform` until `vi.restoreAllMocks`. */
export function stubPlatform(platform: NodeJS.Platform): void {
  // Node defines it as a value, which vi.spyOn's getter form cannot replace.
  const own = Object.getOwnPropertyDescriptor(process, "platform")!;
  if (own.get === undefined)
    Object.defineProperty(process, "platform", {
      configurable: true,
      enumerable: true,
      get: () => own.value as NodeJS.Platform,
    });
  vi.spyOn(process, "platform", "get").mockReturnValue(platform);
}
