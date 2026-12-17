import { performance } from 'node:perf_hooks';
import { LiveRun } from '../dist/workers.js';
import { renderWorkerPanel } from '../dist/worker-panel.js';
import { linePatch } from '../dist/layout.js';
import { palette, type Tone } from '../dist/colors.js';

const warmupFrames = 100;
const measuredFrames = 1400;
const fastInterval = 1000 / 120;
const paint = (value: string, tone: Tone): string =>
    value ? `\u001b[${palette[tone]}m${value}\u001b[0m` : value;

interface Workload {
    workers: number;
    columns: number;
    rows: number;
    frameIntervalMs: number;
}

function measure({ workers, columns, rows, frameIntervalMs }: Workload) {
    let now = 0;
    const run = new LiveRun(() => now);
    run.reset(workers ? 10_000 : 0, workers);
    for (let slot = 0; slot < workers; slot++)
        run.begin(
            {
                title: `Worker ${slot + 1}: validate a Unicode journey 🎵`,
                expectedStatus: 'passed',
                retries: 1,
            },
            {
                parallelIndex: slot,
                workerIndex: slot,
                retry: 0,
                status: 'passed',
                duration: 0,
            },
        );
    let previous = renderWorkerPanel(run, columns, rows, 0, paint);
    const samples: number[] = [];
    let bytes = 0;
    for (let frame = 0; frame < warmupFrames + measuredFrames; frame++) {
        now = frame * frameIntervalMs;
        const start = performance.now();
        const next = renderWorkerPanel(run, columns, rows, now, paint);
        let patchBytes = 0;
        for (let row = 0; row < next.length; row++) {
            const patch = linePatch(previous[row] ?? '', next[row]!);
            if (patch) patchBytes += Buffer.byteLength(patch.text);
        }
        previous = next;
        if (frame >= warmupFrames) {
            samples.push(performance.now() - start);
            bytes += patchBytes;
        }
    }
    samples.sort((a, b) => a - b);
    return {
        workers,
        columns,
        rows,
        frames: samples.length,
        medianMs: +samples[Math.floor(samples.length / 2)]!.toFixed(3),
        p95Ms: +samples[Math.floor(samples.length * 0.95)]!.toFixed(3),
        meanPatchBytes: +(bytes / measuredFrames).toFixed(1),
        frameIntervalMs: +frameIntervalMs.toFixed(3),
    };
}

const workloads: Workload[] = [
    { workers: 10, columns: 136, rows: 36, frameIntervalMs: 120 },
    ...[0, 1, 32, 64].map((workers) => ({
        workers,
        columns: 136,
        rows: Math.max(24, workers + 7),
        frameIntervalMs: fastInterval,
    })),
    { workers: 64, columns: 32, rows: 8, frameIntervalMs: fastInterval },
];
console.log(
    JSON.stringify(
        {
            node: process.version,
            platform: process.platform,
            workloads: workloads.map(measure),
            note: 'Synthetic color render and text patches. Excludes timers, terminal I/O, test execution, diagnostics, and integrations.',
        },
        null,
        2,
    ),
);
