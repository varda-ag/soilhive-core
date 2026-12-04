// The message a page in an iframe posts to its parent with its height (docs/frontend/data-catalogue.md)
export const RESIZE_MESSAGE_TYPE = 'soilhive:resize';

/** Whether the page runs inside an iframe. Always false on the server. */
export function isInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    // Some browsers refuse to read window.top from a cross-origin frame
    return true;
  }
}
