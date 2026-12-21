import { createContext } from 'react';

// Opens the form that saves the map's search, which the page holds: it stays open while the
// bookmarks that open it come and go with the layout (the map's popup on a desktop, the bar under
// the map on a phone). Where no page holds the form, the bookmarks are not shown.
export const SaveSearchContext = createContext<(() => void) | undefined>(undefined);
