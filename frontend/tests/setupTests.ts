import '@testing-library/jest-dom';
import { TextEncoder, TextDecoder } from 'util';

global.TextEncoder = TextEncoder as any;
global.TextDecoder = TextDecoder as any;

// jsdom ships no canvas implementation: getContext('2d') already returns null,
// but it also logs a "Not implemented" error for every call.
// Guarded: this file also runs for suites using the node test environment,
// which has no DOM globals at all.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = () => null;
}

// jsdom's Blob has no arrayBuffer()
if (typeof Blob !== 'undefined' && typeof FileReader !== 'undefined' && !Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}

if (typeof global.structuredClone === 'undefined') {
  global.structuredClone = <T>(obj: T): T => JSON.parse(JSON.stringify(obj));
}

// useId values (_r_0_, _r_1_, …) come from a counter that every test in a file shares, so a snapshot
// would change whenever a test is added above it or the tests run in another order. Snapshots show
// them as useId-1, useId-2, … in the order they first appear, so a label's `for` still matches its input's id.
const USE_ID = /^_r_[0-9a-z]+_$/;

function elementsIn(node: Element | DocumentFragment) {
  const descendants = Array.from(node.querySelectorAll('*'));
  return node instanceof Element ? [node, ...descendants] : descendants;
}

function hasUseId(element: Element) {
  return Array.from(element.attributes).some(attribute => attribute.value.split(' ').some(token => USE_ID.test(token)));
}

if (typeof Element !== 'undefined') {
  expect.addSnapshotSerializer({
    test: value => (value instanceof Element || value instanceof DocumentFragment) && elementsIn(value).some(hasUseId),
    serialize: (value: Element | DocumentFragment, config, indentation, depth, refs, printer) => {
      const copy = value.cloneNode(true) as Element | DocumentFragment;
      const names = new Map<string, string>();
      const stableName = (token: string) => {
        if (!names.has(token)) names.set(token, `useId-${names.size + 1}`);
        return names.get(token)!;
      };
      elementsIn(copy)
        .filter(hasUseId)
        .forEach(element => {
          Array.from(element.attributes).forEach(attribute => {
            attribute.value = attribute.value
              .split(' ')
              .map(token => (USE_ID.test(token) ? stableName(token) : token))
              .join(' ');
          });
        });
      // The copy has no useId values left, so this prints it with the usual DOM serializer
      return printer(copy, config, indentation, depth, refs);
    },
  });
}

export const testTimezones = [
  { tz: 'UTC' },
  { tz: 'Europe/London' },
  { tz: 'US/Pacific' },
  { tz: 'US/Eastern' },
  { tz: 'America/Anchorage' },
  { tz: 'Brazil/East' },
  { tz: 'Australia/Adelaide' },
  { tz: 'Etc/GMT-1' },
  { tz: 'Etc/GMT+1' },
  { tz: 'Etc/GMT-9' },
  { tz: 'Etc/GMT+9' },
];
