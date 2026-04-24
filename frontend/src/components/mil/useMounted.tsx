"use client";

import { useEffect, useState } from "react";

/**
 * Returns `true` only after the component has mounted on the client.
 *
 * Use to avoid hydration mismatches when rendering values that *must* differ
 * between server and client — e.g. Date.now() derivatives, user-locale
 * formatters, or anything that depends on the browser environment.
 *
 *   const mounted = useMounted();
 *   // Render a stable placeholder on SSR, the real value after mount
 *   return <span>{mounted ? fmtRelative(iso) : iso.slice(0, 10)}</span>;
 */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}
