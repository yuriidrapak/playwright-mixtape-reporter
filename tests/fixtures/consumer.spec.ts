import assert from 'node:assert/strict';
import Reporter from 'playwright-mixtape-reporter';
import { expect, test } from 'playwright-mixtape-reporter/metrics';
import {
    createSlackPayload,
    createTeamsPayload,
} from 'playwright-mixtape-reporter/integrations';

// Playwright loads this module in the runner and again in the worker.
const runtime = process.versions.bun ? 'bun' : 'node';
assert.equal(runtime, process.env.MIXTAPE_TEST_RUNTIME);

test(`packaged reporter on ${runtime}`, () => {
    expect(typeof Reporter).toBe('function');
    expect(typeof createSlackPayload).toBe('function');
    expect(typeof createTeamsPayload).toBe('function');
});
