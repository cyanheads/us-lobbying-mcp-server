/** @fileoverview Server configuration through the real environment loader. @module tests/config/server-config */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `parseEnvConfig` loads `./.env` from the working directory once per process, and
 * that file fills any variable the test leaves unset. An empty working directory
 * keeps a developer's local `.env` out of these expectations on Node and Bun alike.
 */
const originalCwd = process.cwd();
let emptyCwd: string;
beforeAll(() => {
  emptyCwd = mkdtempSync(join(tmpdir(), 'uslobbying-config-'));
  process.chdir(emptyCwd);
});
afterAll(() => {
  process.chdir(originalCwd);
  rmSync(emptyCwd, { recursive: true, force: true });
});

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('USLOBBYING_LDA_API_KEY', undefined);
  vi.stubEnv('USLOBBYING_DATAFRAME_DROP_ENABLED', undefined);
  vi.stubEnv('USLOBBYING_CLAMP_LIMITS', undefined);
});
afterEach(() => vi.unstubAllEnvs());

async function load() {
  return (await import('../../src/config/server-config.js')).getServerConfig();
}

describe('server environment configuration', () => {
  it('defaults to anonymous access, disabled drop and clamped counts', async () => {
    expect(await load()).toEqual({ dataframeDropEnabled: false, clampLimits: true });
  });
  it.each([
    ['false', false],
    ['0', false],
    ['true', true],
    ['', true],
  ] as const)('parses USLOBBYING_CLAMP_LIMITS %j as %s', async (value, expected) => {
    vi.stubEnv('USLOBBYING_CLAMP_LIMITS', value);
    expect((await load()).clampLimits).toBe(expected);
  });
  it('names the clamp variable when its flag is invalid', async () => {
    vi.stubEnv('USLOBBYING_CLAMP_LIMITS', 'sometimes');
    await expect(load()).rejects.toThrow('USLOBBYING_CLAMP_LIMITS');
  });
  it.each([
    ['true', true],
    ['false', false],
    ['1', true],
    ['0', false],
    ['YES', true],
    ['off', false],
  ] as const)('parses explicit %s as %s', async (value, expected) => {
    vi.stubEnv('USLOBBYING_DATAFRAME_DROP_ENABLED', value);
    expect((await load()).dataframeDropEnabled).toBe(expected);
  });
  it.each(['', `\${USLOBBYING_DATAFRAME_DROP_ENABLED}`])(
    'treats blank or unsubstituted flag %j as unset',
    async (value) => {
      vi.stubEnv('USLOBBYING_DATAFRAME_DROP_ENABLED', value);
      expect((await load()).dataframeDropEnabled).toBe(false);
    },
  );
  it.each(['', `\${USLOBBYING_LDA_API_KEY}`])(
    'treats blank or unsubstituted key %j as absent',
    async (value) => {
      vi.stubEnv('USLOBBYING_LDA_API_KEY', value);
      expect((await load()).ldaApiKey).toBeUndefined();
    },
  );
  it('trims a configured key but preserves a placeholder embedded in a meaningful value', async () => {
    vi.stubEnv('USLOBBYING_LDA_API_KEY', `  synthetic-\${TOKEN}-suffix  `);
    expect((await load()).ldaApiKey).toBe(`synthetic-\${TOKEN}-suffix`);
  });
  it('names the environment variable when a flag is invalid', async () => {
    vi.stubEnv('USLOBBYING_DATAFRAME_DROP_ENABLED', 'maybe');
    await expect(load()).rejects.toThrow('USLOBBYING_DATAFRAME_DROP_ENABLED');
  });
  it('parses lazily and keeps the validated startup configuration', async () => {
    const { getServerConfig } = await import('../../src/config/server-config.js');
    vi.stubEnv('USLOBBYING_DATAFRAME_DROP_ENABLED', 'true');
    expect(getServerConfig().dataframeDropEnabled).toBe(true);
    vi.stubEnv('USLOBBYING_DATAFRAME_DROP_ENABLED', 'false');
    expect(getServerConfig().dataframeDropEnabled).toBe(true);
  });
});
