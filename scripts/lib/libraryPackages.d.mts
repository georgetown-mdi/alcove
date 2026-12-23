// Types for libraryPackages.mjs, which TypeScript tests import.

export const NON_LIBRARY_PACKAGES: string[];
export function libraryPackageDirs(root?: string): string[];
export function librarySourceDirs(root?: string): string[];
export function packageManifest(
  dir: string,
  root?: string,
): { name?: string; scripts?: Record<string, string> };
export function libraryPackageNames(root?: string): string[];
