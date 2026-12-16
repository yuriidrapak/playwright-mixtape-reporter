import type {
    CancellationTokenSource,
    LanguageModelChat,
    LanguageModelChatMessage,
} from 'vscode';
import { maximumAnalysisBytes } from '../../src/ai-vscode/protocol.ts';
import { analysisInstructions } from '../../src/integrations/prompt.ts';
import type { RunReport } from '../../src/integrations/types.ts';

export interface ModelHost {
    cancellation(): Pick<
        CancellationTokenSource,
        'token' | 'cancel' | 'dispose'
    >;
    message(value: string): LanguageModelChatMessage;
    hasAccess(): boolean;
    textPart(value: unknown): string | undefined;
}

async function abortable<T>(
    work: PromiseLike<T>,
    signal: AbortSignal,
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const abort = () => {
            signal.removeEventListener('abort', abort);
            reject(new Error('Model request cancelled'));
        };
        signal.addEventListener('abort', abort, { once: true });
        Promise.resolve(work).then(
            (value) => {
                signal.removeEventListener('abort', abort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener('abort', abort);
                reject(error);
            },
        );
        if (signal.aborted) abort();
    });
}

/** Uses only caller-supplied text. The extension never invokes model-requested tools. */
export async function requestModel(
    model: Pick<LanguageModelChat, 'sendRequest'>,
    host: ModelHost,
    input: string,
    signal: AbortSignal,
    maximum = maximumAnalysisBytes,
): Promise<string> {
    if (!host.hasAccess() || signal.aborted)
        throw new Error('Model access unavailable');
    const cancellation = host.cancellation();
    const cancel = () => cancellation.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
        const response = await abortable(
            model.sendRequest(
                [host.message(analysisInstructions), host.message(input)],
                {
                    justification:
                        'Summarize the explicitly connected workspace’s bounded Playwright run results.',
                    tools: [],
                },
                cancellation.token,
            ),
            signal,
        );
        let output = '';
        let bytes = 0;
        const stream = response.stream[Symbol.asyncIterator]();
        let completed = false;
        try {
            while (true) {
                const next = await abortable(stream.next(), signal);
                if (next.done) {
                    completed = true;
                    break;
                }
                const part = host.textPart(next.value);
                if (part === undefined)
                    throw new Error('Unexpected model response part');
                if (signal.aborted) throw new Error('Request cancelled');
                bytes += Buffer.byteLength(part);
                if (bytes > maximum)
                    throw new Error('Model response exceeded its limit');
                output += part;
            }
        } finally {
            if (!completed && stream.return)
                void Promise.resolve(stream.return()).catch(() => {});
        }
        if (!output.trim() || signal.aborted)
            throw new Error('Model response unavailable');
        return output;
    } finally {
        cancellation.cancel();
        cancellation.dispose();
        signal.removeEventListener('abort', cancel);
    }
}

export function modelAnalyzer(
    model: Pick<LanguageModelChat, 'sendRequest'>,
    host: ModelHost,
): (report: RunReport, signal: AbortSignal) => Promise<string> {
    return (report, signal) =>
        requestModel(model, host, JSON.stringify(report), signal);
}
