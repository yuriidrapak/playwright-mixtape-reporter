import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';
import type { RunReport } from '../integrations/types.ts';

export const bridgeVersion = 1;
export const maximumRequestBytes = 48 * 1024;
export const maximumResponseBytes = 16 * 1024;
export const maximumAnalysisBytes = 12 * 1024;
export const maximumDescriptorBytes = 8192;

export interface ConnectionDescriptor {
    version: 1;
    endpoint: string;
    token: string;
    workspace: string;
    model: string;
}

export function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

export function proof(token: string, message: string): string {
    return createHmac('sha256', token).update(message).digest('hex');
}

export function matchesProof(actual: unknown, expected: string): boolean {
    return (
        typeof actual === 'string' &&
        /^[a-f0-9]{64}$/.test(actual) &&
        timingSafeEqual(
            Buffer.from(actual, 'hex'),
            Buffer.from(expected, 'hex'),
        )
    );
}

export function requestProof(
    token: string,
    id: string,
    nonce: string,
    workspace: string,
    report: RunReport,
): string {
    return proof(
        token,
        `client:${id}:${nonce}:${workspace}:${JSON.stringify(report)}`,
    );
}

const text = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value.length <= limit;
const nonnegative = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;
const integer = (value: unknown): value is number =>
    nonnegative(value) && Number.isSafeInteger(value);

/** Reject unknown fields rather than allowing an IPC caller to attach arbitrary context. */
export function isRunReport(value: unknown): value is RunReport {
    const item = record(value);
    if (
        Object.keys(item).some(
            (key) =>
                ![
                    'title',
                    'status',
                    'startTime',
                    'durationMs',
                    'total',
                    'counts',
                    'issues',
                    'omittedIssues',
                    'globalErrors',
                    'shard',
                    'context',
                ].includes(key),
        )
    )
        return false;
    if (
        !text(item.title, 300) ||
        !['passed', 'failed', 'timedout', 'interrupted'].includes(
            String(item.status),
        ) ||
        !text(item.startTime, 100) ||
        !nonnegative(item.durationMs) ||
        !integer(item.total) ||
        !integer(item.omittedIssues)
    )
        return false;
    const counts = record(item.counts);
    const keys = [
        'passed',
        'failed',
        'flaky',
        'skipped',
        'interrupted',
        'notRun',
    ];
    if (
        Object.keys(counts).length !== keys.length ||
        !keys.every((key) => integer(counts[key]))
    )
        return false;
    if (
        !Array.isArray(item.issues) ||
        item.issues.length > 15 ||
        !item.issues.every((value: unknown) => {
            const issue = record(value);
            return (
                Object.keys(issue).length === 5 &&
                text(issue.title, 400) &&
                text(issue.project, 200) &&
                ['failed', 'flaky', 'interrupted', 'notRun'].includes(
                    String(issue.status),
                ) &&
                integer(issue.attempts) &&
                Array.isArray(issue.errors) &&
                issue.errors.length <= 2 &&
                issue.errors.every((error: unknown) => text(error, 1000))
            );
        })
    )
        return false;
    if (
        !Array.isArray(item.globalErrors) ||
        item.globalErrors.length > 5 ||
        !item.globalErrors.every((error: unknown) => text(error, 1000))
    )
        return false;
    const context = record(item.context);
    if (
        context !== item.context ||
        Object.keys(context).some(
            (key) =>
                !['environment', 'branch', 'runUrl', 'reportUrl'].includes(
                    key,
                ) || !text(context[key], 2000),
        )
    )
        return false;
    if (item.shard !== undefined) {
        const shard = record(item.shard);
        if (
            Object.keys(shard).length !== 2 ||
            !integer(shard.current) ||
            !integer(shard.total) ||
            shard.current < 1 ||
            shard.current > shard.total
        )
            return false;
    }
    return true;
}

/** One JSON frame per protocol stage; bounded before JSON parsing. */
export function receiveFrame(
    socket: Socket,
    maximum: number,
    signal?: AbortSignal,
): Promise<unknown> {
    return new Promise((resolve, reject) => {
        let bytes = 0;
        let input = '';
        const cleanup = () => {
            socket.removeListener('data', data);
            socket.removeListener('close', fail);
            socket.removeListener('error', fail);
            signal?.removeEventListener('abort', fail);
        };
        const fail = () => {
            cleanup();
            reject(new Error('VS Code analysis unavailable'));
        };
        const data = (chunk: string) => {
            bytes += Buffer.byteLength(chunk);
            if (bytes > maximum) {
                fail();
                socket.destroy();
                return;
            }
            input += chunk;
            const newline = input.indexOf('\n');
            if (newline < 0) return;
            if (newline !== input.length - 1) {
                fail();
                socket.destroy();
                return;
            }
            try {
                const value: unknown = JSON.parse(input);
                cleanup();
                resolve(value);
            } catch {
                fail();
                socket.destroy();
            }
        };
        socket.setEncoding('utf8');
        socket.on('data', data);
        socket.once('close', fail);
        socket.once('error', fail);
        signal?.addEventListener('abort', fail, { once: true });
        if (signal?.aborted || socket.destroyed) fail();
    });
}

export function sendFrame(socket: Socket, value: unknown): void {
    socket.write(JSON.stringify(value) + '\n');
}
