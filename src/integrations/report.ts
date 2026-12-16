import type {
    FullResult,
    TestCase,
    TestError,
} from '@playwright/test/reporter';
import { plainText, singleLine } from '../format.ts';
import { httpsUrl } from './config.ts';
import type {
    IntegrationsOptions,
    RunCounts,
    RunIssue,
    RunReport,
} from './types.ts';

export function externalText(
    value: string,
    limit: number,
    redact?: (text: string) => string,
): string {
    const clean = plainText(value);
    const redacted: unknown = redact ? redact(clean) : clean;
    if (typeof redacted !== 'string')
        throw new Error('Invalid redaction output');
    // Bound by Unicode code points, without splitting a surrogate pair.
    let bounded = '';
    let length = 0;
    for (const point of plainText(redacted).trim()) {
        if (length++ >= limit) break;
        bounded += point;
    }
    return bounded;
}

export function createRunReport(
    title: string,
    tests: readonly TestCase[],
    result: FullResult,
    counts: RunCounts,
    globalErrors: readonly TestError[],
    options: IntegrationsOptions,
    shard?: { current: number; total: number },
): RunReport {
    const clean = (value: string, limit: number) =>
        externalText(value, limit, options.redactText);
    const issues: RunIssue[] = [];
    let issueCount = 0;
    let issueBytes = 0;
    let issueBudgetFull = false;
    for (const test of tests) {
        const last = test.results.at(-1);
        const outcome = test.outcome();
        const status = !last
            ? 'notRun'
            : last.status === 'interrupted'
              ? 'interrupted'
              : outcome === 'flaky'
                ? 'flaky'
                : outcome === 'unexpected'
                  ? 'failed'
                  : undefined;
        if (!status) continue;
        issueCount++;
        if (issues.length >= 15 || issueBudgetFull) continue;
        let attempt = last;
        if (status === 'flaky') {
            for (let index = test.results.length - 1; index >= 0; index--) {
                const candidate = test.results[index]!;
                if (
                    candidate.status !== test.expectedStatus &&
                    candidate.status !== 'skipped'
                ) {
                    attempt = candidate;
                    break;
                }
            }
        }
        const issue: RunIssue = {
            title: singleLine(clean(test.title, 200)),
            project: singleLine(clean(test.parent.project()?.name ?? '', 100)),
            status,
            attempts: test.results.length,
            errors: (attempt?.errors ?? [])
                .slice(0, 2)
                .map((error) =>
                    clean(
                        error.message ??
                            error.value ??
                            'No error message provided.',
                        500,
                    ),
                ),
        };
        const size = Buffer.byteLength(JSON.stringify(issue));
        if (issueBytes + size > 20 * 1024) {
            issueBudgetFull = true;
            continue;
        }
        issueBytes += size;
        issues.push(issue);
    }
    const context: RunReport['context'] = {};
    for (const key of ['environment', 'branch'] as const)
        if (options.context?.[key] !== undefined)
            context[key] = singleLine(clean(options.context[key], 200));
    for (const key of ['runUrl', 'reportUrl'] as const)
        if (options.context?.[key] !== undefined) {
            const value = clean(options.context[key], 1000);
            // Allow a redactor to remove a link entirely; reject malformed replacements.
            if (value) context[key] = httpsUrl(value, key);
        }
    return {
        title: singleLine(clean(title, 150)),
        status: result.status,
        startTime: result.startTime.toISOString(),
        durationMs: result.duration,
        total: tests.length,
        counts: { ...counts },
        issues,
        omittedIssues: issueCount - issues.length,
        globalErrors: globalErrors
            .slice(0, 5)
            .map((error) =>
                clean(error.message ?? error.value ?? 'Global error', 500),
            ),
        ...(shard ? { shard: { ...shard } } : {}),
        context,
    };
}

export function hasIssues(report: RunReport): boolean {
    return (
        report.status !== 'passed' ||
        report.counts.failed > 0 ||
        report.counts.flaky > 0 ||
        report.globalErrors.length > 0
    );
}
