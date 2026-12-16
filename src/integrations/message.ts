import { duration } from '../format.ts';
import { externalText } from './report.ts';
import type { RunReport, WebhookOptions } from './types.ts';

export function messageLines(report: RunReport): string[] {
    const counts = report.counts;
    return [
        `RUN ${report.status.toUpperCase()}${report.shard ? ` · shard ${report.shard.current}/${report.shard.total}` : ''}`,
        `[PASS] ${counts.passed}   [FAIL] ${counts.failed}   [FLAKY] ${counts.flaky}   [SKIP] ${counts.skipped}`,
        ...(counts.interrupted ? [`[STOP] ${counts.interrupted}`] : []),
        ...(counts.notRun ? [`[NOT RUN] ${counts.notRun}`] : []),
        `Pass rate: ${counts.passed}/${report.total} (${report.total ? ((counts.passed / report.total) * 100).toFixed(1) : '0.0'}%) · Duration: ${duration(report.durationMs)}`,
        ...(report.context.environment
            ? [`Environment: ${report.context.environment}`]
            : []),
        ...(report.context.branch ? [`Branch: ${report.context.branch}`] : []),
        `Started: ${report.startTime}`,
    ];
}

export function issueLines(
    report: RunReport,
    options: Pick<WebhookOptions, 'includeFailures'>,
): string[] {
    if (!options.includeFailures) return [];
    const issues = report.issues
        .slice(0, 5)
        .map((issue) =>
            externalText(
                `[${issue.status.toUpperCase()}] ${issue.project ? `${issue.project}: ` : ''}${issue.title}\n${issue.errors[0] ?? 'No error message recorded.'}`,
                480,
            ),
        );
    const omitted =
        report.omittedIssues + Math.max(0, report.issues.length - 5);
    return [
        ...issues,
        ...report.globalErrors
            .slice(0, 2)
            .map((error) => `Global error: ${error.slice(0, 300)}`),
        ...(omitted ? [`${omitted} more issues omitted.`] : []),
    ];
}

export function reportLinks(
    report: RunReport,
): { label: string; url: string }[] {
    return [
        ...(report.context.runUrl
            ? [{ label: 'Workflow run', url: report.context.runUrl }]
            : []),
        ...(report.context.reportUrl
            ? [{ label: 'HTML report', url: report.context.reportUrl }]
            : []),
    ];
}
