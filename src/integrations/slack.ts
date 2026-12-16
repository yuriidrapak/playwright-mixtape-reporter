import { issueLines, messageLines, reportLinks } from './message.ts';
import type { RunReport, WebhookOptions } from './types.ts';

/** Pure preview builder. Dynamic content uses plain_text to avoid mentions/markup. */
export function createSlackPayload(
    report: RunReport,
    analysis?: string,
    options: Pick<WebhookOptions, 'includeAi' | 'includeFailures'> = {},
) {
    const lines = messageLines(report);
    const sections = [
        lines.join('\n'),
        ...issueLines(report, options),
        ...(analysis && options.includeAi !== false
            ? [`AI failure analysis (suggestions)\n${analysis}`]
            : []),
    ];
    const escape = (value: string) =>
        value
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
    return {
        text: escape(
            [`🎵 ${report.title} · FINAL MIX`, ...sections].join('\n\n'),
        ),
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
        blocks: [
            {
                type: 'header',
                text: {
                    type: 'plain_text',
                    text: `🎵 ${report.title}`.slice(0, 150),
                    emoji: true,
                },
            },
            ...sections.map((text) => ({
                type: 'section',
                text: { type: 'plain_text', text, emoji: true },
            })),
            ...reportLinks(report).map(({ label, url }) => ({
                type: 'actions',
                elements: [
                    {
                        type: 'button',
                        text: { type: 'plain_text', text: label },
                        url,
                    },
                ],
            })),
        ],
    };
}
