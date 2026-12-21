import { useEffect, useRef, useState } from 'react';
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

// A Map link opened in place, while the page is open (a saved search, SP-6150): each part of the page
// that holds the map's state takes its own part, as it would from a page load of the link
type Listener = (link: RestoredMapLink) => void;
const listeners = new Set<Listener>();

export function applyMapLinkInPlace(link: RestoredMapLink): void {
  listeners.forEach(listener => listener(link));
}

/** Calls `listener` with every Map link opened in place while the component is mounted. */
export function useMapLinkAppliedInPlace(listener: Listener): void {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => {
    const call: Listener = link => latest.current(link);
    listeners.add(call);
    return () => {
      listeners.delete(call);
    };
  }, []);
}
