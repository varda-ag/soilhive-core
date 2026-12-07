import { useEffect, useState } from 'react';
import type { RestoredMapLink } from '../domain/mapLink';

// The Map link this page load opened (docs/adr/0089), set by MapLinkGate before the providers mount
let restored: Partial<RestoredMapLink> = {};

export function setRestoredMapLink(value: Partial<RestoredMapLink> | undefined): void {
  restored = { ...value };
}

/**
 * One part of the Map link this page load opened, read once when the component mounts and then
 * forgotten, so a later mount starts afresh. Cleared in an effect: StrictMode calls state
 * initialisers twice and keeps either result.
 */
export function useRestoredMapLink<K extends keyof RestoredMapLink>(part: K): RestoredMapLink[K] | undefined {
  const [state] = useState(() => restored[part]);
  useEffect(() => {
    delete restored[part];
  }, [part]);
  return state;
}
