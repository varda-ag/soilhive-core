import { createContext } from 'react';

// Opens the request form, which the page holds: it stays open, with what was typed, while the links
// to it come and go with the layout (the map's popup on a desktop, the bar under the map on a phone).
// Where no page holds the form, the links are not shown.
export const MoreDataUserRequestContext = createContext<(() => void) | undefined>(undefined);
