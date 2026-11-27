import { useEffect, useState } from 'react';

/**
 * Resolve the portal origin after hydration.
 *
 * Reading `window.location.origin` during render would make the server and
 * client markup disagree. The effect keeps the value empty during SSR and
 * fills it in once the browser is available.
 */
export function usePortalOrigin(): string | null {
  const [origin, setOrigin] = useState<string | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  return origin;
}
