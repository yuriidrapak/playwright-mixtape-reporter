import { issueLines, messageLines, reportLinks } from './message.ts';
import type { RunReport, WebhookOptions } from './types.ts';

// Adaptive Card TextBlocks interpret Markdown; keep untrusted text literal.
function literal(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+.!<>|~]/g, '\\$&');
}

/** Teams Workflows payload; no retired Office 365 connector MessageCard format. */
export function createTeamsPayload(
    report: RunReport,
    analysis?: string,
    options: Pick<WebhookOptions, 'includeAi' | 'includeFailures'> = {},
) {
    const block = (text: string) => ({
        type: 'TextBlock',
        text: literal(text),
        wrap: true,
    });
    const color =
        report.status !== 'passed'
            ? 'Attention'
            : report.counts.flaky
              ? 'Warning'
              : 'Good';
    return {
        type: 'message',
        attachments: [
            {
                contentType: 'application/vnd.microsoft.card.adaptive',
                contentUrl: null,
                content: {
                    $schema:
                        'http://adaptivecards.io/schemas/adaptive-card.json',
                    type: 'AdaptiveCard',
                    version: '1.2',
                    body: [
                        {
                            ...block(`🎵 ${report.title} · FINAL MIX`),
                            weight: 'Bolder',
                            size: 'Medium',
                            color,
                        },
                        block(messageLines(report).join('\n\n')),
                        ...issueLines(report, options).map(block),
                        ...(analysis && options.includeAi !== false
                            ? [
                                  {
                                      ...block(
                                          'AI failure analysis (suggestions)',
                                      ),
                                      weight: 'Bolder',
                                  },
                                  block(analysis),
                              ]
                            : []),
                    ],
                    actions: reportLinks(report).map(({ label, url }) => ({
                        type: 'Action.OpenUrl',
                        title: label,
                        url,
                    })),
                },
            },
        ],
    };
}
