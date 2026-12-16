import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, open, realpath, rename, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunReport } from '../../src/integrations/types.ts';
import {
    bridgeVersion,
    isRunReport,
    matchesProof,
    maximumAnalysisBytes,
    maximumRequestBytes,
    proof,
    receiveFrame,
    record,
    requestProof,
    sendFrame,
    type ConnectionDescriptor,
} from '../../src/ai-vscode/protocol.ts';

export interface BridgeOptions {
    workspace: string;
    model: string;
    analyze: (report: RunReport, signal: AbortSignal) => Promise<string>;
    timeoutMs?: number;
}

export interface BridgeSession {
    connectionFile: string;
    dispose(): Promise<void>;
}

/** An explicitly started workspace service. No TCP listeners or provider credentials. */
export async function startBridge(
    options: BridgeOptions,
): Promise<BridgeSession> {
    const workspace = await realpath(options.workspace);
    // Client disconnects cancel requests before this server-side ceiling.
    const timeout = options.timeoutMs ?? 120_000;
    if (
        !Number.isInteger(timeout) ||
        timeout < 10 ||
        timeout > 120_000 ||
        !options.model ||
        options.model.length > 200
    )
        throw new Error('Invalid bridge settings');
    const directory = await mkdtemp(join(tmpdir(), 'mixtape-vscode-'));
    await chmod(directory, 0o700);
    const token = randomBytes(32).toString('hex');
    const endpoint =
        process.platform === 'win32'
            ? `\\\\.\\pipe\\mixtape-vscode-${randomBytes(16).toString('hex')}`
            : join(directory, 'bridge.sock');
    const connectionFile = join(directory, 'connection.json');
    const sockets = new Set<Socket>();
    let active = false;
    let closing = false;
    let disposal: Promise<void> | undefined;
    const server = createServer((socket) => {
        socket.on('error', () => {});
        if (closing || sockets.size >= 4) {
            socket.destroy();
            return;
        }
        sockets.add(socket);
        const controller = new AbortController();
        socket.once('close', () => {
            sockets.delete(socket);
            controller.abort();
        });
        const timer = setTimeout(() => {
            controller.abort();
            socket.destroy();
        }, timeout);
        timer.unref();
        void (async () => {
            let ownsAnalysis = false;
            try {
                const hello = record(
                    await receiveFrame(socket, 1024, controller.signal),
                );
                if (
                    hello.version !== bridgeVersion ||
                    hello.kind !== 'hello' ||
                    typeof hello.id !== 'string' ||
                    !/^[a-f0-9-]{36}$/.test(hello.id)
                )
                    throw new Error();
                const id = hello.id;
                const nonce = randomBytes(32).toString('hex');
                const pending = receiveFrame(
                    socket,
                    maximumRequestBytes,
                    controller.signal,
                );
                sendFrame(socket, {
                    version: bridgeVersion,
                    kind: 'challenge',
                    id,
                    nonce,
                    proof: proof(token, `server:${id}:${nonce}`),
                });
                const request = record(await pending);
                if (
                    request.version !== bridgeVersion ||
                    request.kind !== 'analyze' ||
                    request.id !== id ||
                    request.nonce !== nonce ||
                    request.workspace !== workspace ||
                    !isRunReport(request.report) ||
                    !matchesProof(
                        request.proof,
                        requestProof(
                            token,
                            id,
                            nonce,
                            workspace,
                            request.report,
                        ),
                    )
                )
                    throw new Error();
                if (active) {
                    socket.end(
                        JSON.stringify({
                            version: bridgeVersion,
                            id,
                            kind: 'unavailable',
                        }) + '\n',
                    );
                    return;
                }
                active = true;
                ownsAnalysis = true;
                // Cancellation rejects this wait even if a misbehaving provider ignores its signal.
                const analysis = await Promise.race([
                    options.analyze(request.report, controller.signal),
                    new Promise<never>((_resolve, reject) => {
                        controller.signal.addEventListener(
                            'abort',
                            () => reject(new Error()),
                            { once: true },
                        );
                    }),
                ]);
                if (
                    controller.signal.aborted ||
                    typeof analysis !== 'string' ||
                    !analysis.trim() ||
                    Buffer.byteLength(analysis) > maximumAnalysisBytes
                )
                    throw new Error();
                socket.end(
                    JSON.stringify({
                        version: bridgeVersion,
                        id,
                        kind: 'result',
                        analysis,
                    }) + '\n',
                );
            } catch {
                // Neither raw provider errors nor request data cross the bridge on failure.
                socket.destroy();
            } finally {
                clearTimeout(timer);
                if (ownsAnalysis) active = false;
            }
        })();
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(
                { path: endpoint, readableAll: false, writableAll: false },
                () => {
                    server.removeListener('error', reject);
                    resolve();
                },
            );
        });
        server.on('error', () => {
            void dispose();
        });
        if (process.platform !== 'win32') await chmod(endpoint, 0o600);
        const descriptor: ConnectionDescriptor = {
            version: 1,
            endpoint,
            token,
            workspace,
            model: options.model,
        };
        const temporary = join(directory, 'connection.tmp');
        const file = await open(temporary, 'wx', 0o600);
        try {
            await file.writeFile(JSON.stringify(descriptor));
            await file.sync();
        } finally {
            await file.close();
        }
        await rename(temporary, connectionFile);
        return { connectionFile, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }

    function dispose(): Promise<void> {
        return (disposal ??= (async () => {
            closing = true;
            for (const socket of sockets) socket.destroy();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await rm(directory, { recursive: true, force: true });
        })());
    }
}
