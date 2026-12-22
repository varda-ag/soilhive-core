import { describe, expect, it } from '@jest/globals';
import { getAppAddress } from '../../src/utils/app-url';

const address = (baseUrl?: string, basePath?: string) => {
  if (baseUrl !== undefined) process.env.APP_BASE_URL = baseUrl;
  if (basePath !== undefined) process.env.APP_BASE_PATH = basePath;
  return getAppAddress();
};

describe('getAppAddress', () => {
  it.each([
    ['https://soilhive.example', undefined, 'soilhive.example', 'https://soilhive.example'],
    ['https://soilhive.example/', '/', 'soilhive.example', 'https://soilhive.example'],
    ['http://localhost:3000', '', 'localhost:3000', 'http://localhost:3000'],
    ['https://soilhive.example', '/app', 'soilhive.example', 'https://soilhive.example/app'],
    ['https://soilhive.example', 'app/v2/', 'soilhive.example', 'https://soilhive.example/app/v2'],
    // The path comes from APP_BASE_PATH alone, as on the frontend (docs/adr/0084)
    ['https://soilhive.example/ignored', '/app', 'soilhive.example', 'https://soilhive.example/app'],
  ])('reads %s with base path %s', (baseUrl, basePath, host, expected) => {
    expect(address(baseUrl, basePath)).toEqual({ host, baseUrl: expected });
  });

  it.each([
    [undefined, undefined],
    ['', '/app'],
    ['soilhive.example', undefined],
    ['localhost:3000', undefined],
    ['https://soilhive.example', '/a b'],
    ['https://soilhive.example', '/../admin'],
  ])('gives no address for %s with base path %s', (baseUrl, basePath) => {
    expect(address(baseUrl, basePath)).toBeUndefined();
  });
});
