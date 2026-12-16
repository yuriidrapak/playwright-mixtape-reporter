import { analyzeRun } from './analysis.ts';
import { postJson, withTimeout } from './http.ts';
import { hasIssues } from './report.ts';
import { createSlackPayload } from './slack.ts';
import { createTeamsPayload } from './teams.ts';
import type {
    IntegrationResult,
    IntegrationsOptions,
    RunReport,
} from './types.ts';

/** Called once after terminal cleanup. Failures never change Playwright's result. */
export async function runIntegrations(
    report: RunReport,
    options: IntegrationsOptions,
): Promise<IntegrationResult> {
    const notices: string[] = [];
    const issues = hasIssues(report);
    const ai = options.ai;
    let analysis: string | undefined;
    if (ai && (ai.when === 'always' || issues)) {
        if (options.dryRun)
            notices.push('AI analysis: dry run; not requested.');
        else {
            try {
                analysis = await analyzeRun(
                    report,
                    ai,
                    options.redactText,
                    (label) => {
                        if ('mode' in ai) notices.push(`AI route: ${label}.`);
                    },
                );
            } catch {
                // Never echo provider errors, credentials, URLs or response bodies.
                notices.push(
                    'AI analysis unavailable; plain results retained.',
                );
            }
        }
    }
    const deliveryNotices = await Promise.all(
        (['slack', 'teams'] as const).map(async (key) => {
            const connector = options[key];
            if (!connector) return undefined;
            const label = key === 'slack' ? 'Slack' : 'Teams';
            if (connector.when === 'on-failure' && !issues)
                return `${label}: skipped (no failures or flaky tests).`;
            if (options.dryRun) return `${label}: dry run; not sent.`;
            try {
                const payload =
                    key === 'slack'
                        ? createSlackPayload(report, analysis, connector)
                        : createTeamsPayload(report, analysis, connector);
                await withTimeout(
                    connector.timeoutMs ?? 10_000,
                    async (signal) =>
                        postJson(connector.webhookUrl, payload, signal),
                );
                return `${label}: sent.`;
            } catch {
                return `${label}: delivery failed; test outcome unchanged.`;
            }
        }),
    );
    for (const notice of deliveryNotices) if (notice) notices.push(notice);
    return {
        ...(analysis && ai && ai.showInTerminal !== false ? { analysis } : {}),
        notices,
    };
}
