import { useEffect, type RefObject } from 'react';
import { isInIframe, RESIZE_MESSAGE_TYPE } from 'utilities/embedding';

/** Inside an iframe, posts the element's height to the parent page each time it changes, so the parent can size the frame */
export function useParentFrameHeight(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element || !isInIframe() || typeof ResizeObserver === 'undefined') return;

    let lastHeight = -1;
    const post = () => {
      const height = Math.ceil(element.getBoundingClientRect().height);
      if (height === lastHeight) return;
      lastHeight = height;
      // A height reveals nothing, so any parent may read it
      window.parent.postMessage({ type: RESIZE_MESSAGE_TYPE, height }, '*');
    };

    const observer = new ResizeObserver(post);
    observer.observe(element);
    post();
    return () => observer.disconnect();
  }, [ref]);
}
