import type { ReactNode } from 'react';

// A [label](url) link, or a bare URL
const LINK_REGEX = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/\S+)/g;

export function linkify(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK_REGEX)) {
    const [whole, label, labelledUrl, bareUrl] = match;
    const url = labelledUrl ?? bareUrl;
    nodes.push(text.slice(last, match.index));
    nodes.push(
      <a key={match.index} href={url} target="_blank" rel="noopener noreferrer">
        {label ?? url}
      </a>,
    );
    last = match.index + whole.length;
  }
  nodes.push(text.slice(last));
  return nodes;
}
