import { dataCatalogueUrl } from '../configuration/routes';
import { escapeHtmlAttribute } from './buildMetadataHead';

/** The Data catalogue's head tags for the server render; both routes name /datasets as canonical (docs/adr/0088) */
export function buildCatalogueHeadHtml(title: string, description: string): string {
  const escapedTitle = escapeHtmlAttribute(title);
  const escapedDescription = escapeHtmlAttribute(description);
  const url = escapeHtmlAttribute(dataCatalogueUrl());

  return `<title>${escapedTitle}</title>
    <meta name="description" content="${escapedDescription}" />
    <link rel="canonical" href="${url}" />

    <meta property="og:title" content="${escapedTitle}" />
    <meta property="og:site_name" content="SoilHive" />
    <meta property="og:url" content="${url}" />
    <meta property="og:description" content="${escapedDescription}" />
    <meta property="og:type" content="website" />

    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="${escapedTitle}" />
    <meta name="twitter:description" content="${escapedDescription}" />`;
}
