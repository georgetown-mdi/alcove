// Types for cliBundle.mjs, which apps/cli/rollup.config.ts imports.

export interface WorkspacePackage {
  name: string;
  dir: string;
}

export const CLI_WORKSPACE: string;
export function cliBundlePackages(root: string): {
  cli: WorkspacePackage;
  workspaces: WorkspacePackage[];
  external: string[];
};
export function isImportOf(names: readonly string[], id: string): boolean;
export function refuseUninstalledImports(
  external: readonly string[],
): import("rollup").Plugin;
