import { useEffect, useState } from "react";

import type { ReactNode } from "react";

/**
 * A polite live region around text the page also shows. Text a region is
 * mounted with is often not announced, so what it holds is added in the commit
 * after its mount: a caller may mount it together with its text.
 */
export function StatusRegion({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return <div role="status">{mounted && children}</div>;
}
