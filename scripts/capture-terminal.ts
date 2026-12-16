import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface CapturedChunk {
    at: number;
    text: string;
}

interface TerminalCaptureOptions {
    command: readonly [string, ...string[]];
    cwd: string;
    columns: number;
    rows: number;
    timeoutMs?: number;
    signal?: AbortSignal;
}

const bootstrap = fileURLToPath(
    new URL('./capture-terminal-child.ts', import.meta.url),
);

export async function captureTerminal(
    options: TerminalCaptureOptions,
): Promise<CapturedChunk[]> {
    if (process.platform !== 'darwin' && process.platform !== 'linux')
        throw new Error('Terminal capture requires macOS or Linux');
    const timeoutMs = options.timeoutMs ?? 30_000;
    for (const [value, maximum] of [
        [options.columns, 500],
        [options.rows, 200],
        [timeoutMs, 120_000],
    ] as const)
        if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
            throw new Error('Invalid terminal capture dimensions or timeout');
    if (options.signal?.aborted) throw new Error('Terminal capture cancelled');
    const marker = randomUUID();
    const argv = [
        process.execPath,
        bootstrap,
        String(options.columns),
        String(options.rows),
        String(timeoutMs),
        marker,
        ...options.command,
    ];
    const quote = (value: string): string =>
        "'" + value.replaceAll("'", "'\\''") + "'";
    const args =
        process.platform === 'darwin'
            ? ['-q', '/dev/null', ...argv]
            : [
                  '-q',
                  '-e',
                  '-c',
                  `exec ${argv.map(quote).join(' ')}`,
                  '/dev/null',
              ];
    const env: NodeJS.ProcessEnv = {};
    for (const name of [
        'PATH',
        'HOME',
        'TMPDIR',
        'LANG',
        'LC_ALL',
        'SYSTEMROOT',
    ])
        if (process.env[name] !== undefined) env[name] = process.env[name];
    Object.assign(env, {
        CI: '',
        TERM: 'xterm-256color',
        FORCE_COLOR: '1',
        PLAYWRIGHT_MIXTAPE_INTERACTIVE: 'false',
        SHELL: '/bin/sh',
    });

    return new Promise<CapturedChunk[]>((resolve, reject) => {
        const child = spawn('script', args, {
            cwd: options.cwd,
            env,
            detached: true,
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const started = performance.now();
        const chunks: CapturedChunk[] = [];
        const readyMarker = new RegExp(`\0${marker}:(\\d{1,10})\0`);
        let preamble = '';
        let ownerPid: number | undefined;
        let bytes = 0;
        let finished = false;
        let failure: Error | undefined;
        let escalation: ReturnType<typeof setTimeout> | undefined;
        let settlement: ReturnType<typeof setTimeout> | undefined;
        const kill = (signal: NodeJS.Signals): void => {
            if (!child.pid) return;
            try {
                process.kill(-child.pid, signal);
            } catch {
                /* The recorder already exited. */
            }
        };
        // The PTY recorder can exit before forwarding a signal to the detached command's owner.
        const stopOwner = (): void => {
            if (!ownerPid) return;
            try {
                process.kill(ownerPid, 'SIGTERM');
            } catch {
                /* The owner already exited. */
            }
        };
        const ownerExit = () => {
            stopOwner();
            kill('SIGKILL');
        };
        const finish = (code: number | null): void => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            clearTimeout(escalation);
            clearTimeout(settlement);
            options.signal?.removeEventListener('abort', abort);
            process.removeListener('exit', ownerExit);
            kill('SIGKILL');
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            if (failure) reject(failure);
            else if (code === 124)
                reject(new Error('Terminal capture timed out'));
            else if (code !== 0)
                reject(new Error(`Terminal capture failed (${code})`));
            else if (!ownerPid)
                reject(new Error('Terminal capture did not initialize'));
            else resolve(chunks);
        };
        const fail = (message: string): void => {
            if (finished || failure) return;
            failure = new Error(message);
            if (ownerPid) stopOwner();
            else kill('SIGTERM');
            escalation = setTimeout(() => kill('SIGKILL'), 800);
            settlement = setTimeout(() => finish(null), 1000);
        };
        const abort = () => fail('Terminal capture cancelled');
        options.signal?.addEventListener('abort', abort, { once: true });
        process.once('exit', ownerExit);
        const deadline = setTimeout(
            () => fail('Terminal capture timed out'),
            timeoutMs + 1000,
        );
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (text: string) => {
            if (finished || (failure && ownerPid)) return;
            bytes += Buffer.byteLength(text);
            if (bytes > 4 * 1024 * 1024 || chunks.length >= 16_384) {
                fail('Terminal capture exceeds output budget');
                return;
            }
            if (!ownerPid) {
                preamble += text;
                const match = readyMarker.exec(preamble);
                if ((match?.index ?? preamble.length) > 8192) {
                    preamble = '';
                    fail('Terminal capture did not initialize');
                    return;
                }
                if (!match) return;
                const pid = Number(match[1]);
                if (pid <= 1 || pid > 0x7fffffff) {
                    fail('Terminal capture did not initialize');
                    return;
                }
                ownerPid = pid;
                if (failure) return stopOwner();
                text = preamble.slice(match.index + match[0].length);
                preamble = '';
            }
            if (text) chunks.push({ at: performance.now() - started, text });
        });
        child.stderr.on('data', (data: Buffer) => {
            bytes += data.byteLength;
            if (bytes > 4 * 1024 * 1024)
                fail('Terminal capture exceeds output budget');
        });
        child.once('error', () => fail('Terminal capture unavailable'));
        child.once('close', finish);
        if (options.signal?.aborted) abort();
    });
}
