import { describe, it, expect } from '@jest/globals';
import { parseExtractionRatio } from '../../src/utils/extractionRatio';

describe('parseExtractionRatio', () => {
  it.each([
    ['1:2.5', 'mass / volume', 2.5],
    ['1:50', 'mass / volume', 50],
    [' 1:5 ', 'mass / volume', 5],
    ['1:2.5', 'mass / mass', 2.5],
    ['1:10', null, 10],
    ['1:10', '', 10],
    ['1:10', 'Mass  /  Volume', 10],
  ])('reads %s with base %s as %s L/kg', (ratio, base, expected) => {
    expect(parseExtractionRatio(ratio, base)).toBe(expected);
  });

  it.each([
    ['saturated paste', 'mass / volume'],
    ['01:05', 'mass / volume'],
    ['00:01', null],
    ['0:1', null],
    ['1:0', null],
    ['2:5', null],
    ['1:2,5', null],
    ['', null],
    [null, null],
    ['1:2.5', 'volume / volume'],
    ['1:2.5', 'unknown base'],
  ])('gives no usable ratio for %s with base %s', (ratio, base) => {
    expect(parseExtractionRatio(ratio, base)).toBeNull();
  });
});
