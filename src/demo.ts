import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import MixtapeReporter from './index.ts';
import { createDemoCases } from './demo-data.ts';
import type {
    FullConfig,
    Suite,
    TestCase,
    TestResult,
} from '@playwright/test/reporter';

const { values } = parseArgs({
    options: {
        workers: { type: 'string', default: '6' },
        scenario: { type: 'string', default: 'passed' },
        'color-mode': { type: 'string', default: 'auto' },
        ai: { type: 'boolean', default: false },
        speed: { type: 'string', default: '1' },
        fps: { type: 'string' },
    },
});
const workers = Number(values.workers);
const scenario = values.scenario;
if (scenario !== 'passed' && scenario !== 'failed')
    throw new Error('--scenario must be passed or failed');
const cases = createDemoCases(workers, scenario);
const speed = Number(values.speed);
if (!Number.isFinite(speed) || speed < 0.25 || speed > 8)
    throw new Error('--speed must be a number between 0.25 and 8');
const started = performance.now();
const startTime = new Date();
const colorMode = values['color-mode'];
if (colorMode !== 'auto' && colorMode !== 'color' && colorMode !== 'bw')
    throw new Error('--color-mode must be auto, color or bw');
const source = fileURLToPath(import.meta.url);
const tests: TestCase[] = cases.map(({ project, title, outcome }) => {
    return {
        title,
        retries: outcome === 'flaky' || outcome === 'failed' ? 1 : 0,
        expectedStatus: 'passed',
        results: [] as TestResult[],
        parent: { project: () => ({ name: project }) },
        location: { file: source, line: 1, column: 1 },
        titlePath: () => ['', project, 'demo.ts', title],
        outcome(this: TestCase) {
            const last = this.results.at(-1);
            if (!last || last.status === 'skipped') return 'skipped';
            if (last.status !== 'passed') return 'unexpected';
            return last.retry ? 'flaky' : 'expected';
        },
    } as unknown as TestCase;
});
const reporter = new MixtapeReporter({
    title: 'DEMO / simulated test events',
    animations: true,
    ...(values.fps === undefined ? {} : { animationFps: Number(values.fps) }),
    colorMode,
    outputFile: false,
    ...(values.ai
        ? {
              integrations: {
                  ai: {
                      provider: 'custom',
                      when: 'always',
                      analyze: (report) =>
                          (report.counts.failed
                              ? '- DEMO analysis: the failed transfer quote needs a review of its availability preconditions.'
                              : '- DEMO analysis: this run has no remaining failed tests.') +
                          '\n- The expired session recovered on retry; inspect token refresh and shared setup before changing assertions.',
                  },
              },
          }
        : {}),
});
reporter.onBegin(
    { workers, rootDir: process.cwd() } as FullConfig,
    { allTests: () => tests } as Suite,
);
const controller = new AbortController();
const interrupt = () => controller.abort();
const pause = (milliseconds: number) =>
    delay(milliseconds / speed, undefined, { signal: controller.signal });
process.once('SIGINT', interrupt);
try {
    await Promise.all(
        Array.from({ length: workers }, async (_, slot) => {
            let processIndex = slot;
            await pause((slot % 10) * 90);
            for (let job = 0; job < 3; job++) {
                if (job) await pause(240 + ((slot * 97 + job * 131) % 380));
                const index = slot * 3 + job;
                const current = tests[index]!;
                const fixture = cases[index]!;
                const skipped = fixture.outcome === 'skipped';
                const retries = current.retries;
                for (let retry = 0; retry <= retries; retry++) {
                    if (retry) {
                        await pause(720);
                        // Every restarted worker receives a fresh process index.
                        processIndex += workers;
                    }
                    const result: TestResult = {
                        parallelIndex: slot,
                        workerIndex: skipped ? -1 : processIndex,
                        retry,
                        status: 'passed',
                        errors: [],
                        annotations: [],
                        attachments: [],
                        stderr: [],
                        stdout: [],
                        steps: [],
                        duration: 0,
                        startTime: new Date(),
                    };
                    if (skipped) {
                        result.status = 'skipped';
                    } else {
                        const attemptStart = performance.now();
                        reporter.onTestBegin(current, result);
                        await pause(fixture.durationMs + retry * 600);
                        result.duration = performance.now() - attemptStart;
                        if (fixture.outcome === 'flaky' && retry === 0) {
                            result.status = 'failed';
                            result.errors.push({
                                message:
                                    'Demo fixture: session expired (401); refresh is retried before checkout.',
                            });
                        } else if (fixture.outcome === 'failed') {
                            result.status = 'failed';
                            result.errors.push({
                                message:
                                    'Demo fixture: expected an available transfer quote; inventory returned no seats (409).',
                            });
                        }
                    }
                    current.results.push(result);
                    reporter.onTestEnd(current, result);
                }
            }
        }),
    );
} catch (error) {
    if (!controller.signal.aborted) throw error;
} finally {
    process.removeListener('SIGINT', interrupt);
    await reporter.onEnd({
        status: controller.signal.aborted ? 'interrupted' : scenario,
        duration: performance.now() - started,
        startTime,
    });
    await reporter.onExit();
    if (controller.signal.aborted) process.exitCode = 130;
}
