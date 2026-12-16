import { httpsUrl } from './config.ts';

export async function withTimeout<T>(
    timeoutMs: number,
    operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Integration timed out'));
        }, timeoutMs);
    });
    try {
        return await Promise.race([
            Promise.resolve().then(() => operation(controller.signal)),
            timeout,
        ]);
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

/** HTTPS only; no redirects, response logging, retries, or unlimited body reads. */
export async function postJson(
    url: string,
    payload: unknown,
    signal: AbortSignal,
    headers: Record<string, string> = {},
    readResponse = false,
): Promise<unknown> {
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > 64 * 1024)
        throw new Error('Integration payload exceeds budget');
    const response = await fetch(httpsUrl(url, 'Integration endpoint'), {
        method: 'POST',
        redirect: 'error',
        headers: { ...headers, 'content-type': 'application/json' },
        body,
        signal,
    });
    try {
        if (!response.ok) throw new Error('Integration request failed');
        if (!readResponse) return undefined;
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Integration response missing');
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let size = 0;
        let text = '';
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > 64 * 1024)
                    throw new Error('Integration response exceeds budget');
                text += decoder.decode(value, { stream: true });
            }
            text += decoder.decode();
        } finally {
            reader.releaseLock();
        }
        return JSON.parse(text) as unknown;
    } finally {
        await response.body?.cancel().catch(() => undefined);
    }
}
