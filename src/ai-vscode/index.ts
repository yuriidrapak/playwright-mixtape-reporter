import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { RunReport, VsCodeConnection } from '../integrations/types.ts';
import {
    bridgeVersion,
    isRunReport,
    matchesProof,
    maximumAnalysisBytes,
    maximumDescriptorBytes,
    maximumRequestBytes,
    maximumResponseBytes,
    proof,
    receiveFrame,
    record,
    requestProof,
    sendFrame,
    type ConnectionDescriptor,
} from './protocol.ts';

function privateStat(stat: Stats): boolean {
    return (
        process.platform === 'win32' ||
        ((stat.mode & 0o077) === 0 &&
            (process.getuid === undefined || stat.uid === process.getuid()))
    );
}

async function connection(
    path: string,
    workspace: string,
): Promise<ConnectionDescriptor> {
    const parent = await lstat(dirname(path));
    if (
        !parent.isDirectory() ||
        parent.isSymbolicLink() ||
        !privateStat(parent)
    )
        throw new Error();
    const initial = await lstat(path);
    if (!initial.isFile() || initial.isSymbolicLink()) throw new Error();
    const file = await open(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
        const stat = await file.stat();
        if (
            !stat.isFile() ||
            stat.ino !== initial.ino ||
            stat.dev !== initial.dev ||
            stat.nlink !== 1 ||
            !privateStat(stat) ||
            stat.size < 1 ||
            stat.size > maximumDescriptorBytes
        )
            throw new Error();
        const buffer = Buffer.alloc(maximumDescriptorBytes + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > maximumDescriptorBytes) throw new Error();
        const item = record(
            JSON.parse(
                buffer.subarray(0, bytesRead).toString('utf8'),
            ) as unknown,
        );
        if (
            item.version !== bridgeVersion ||
            typeof item.token !== 'string' ||
            !/^[a-f0-9]{64}$/.test(item.token) ||
            item.workspace !== workspace ||
            typeof item.endpoint !== 'string' ||
            typeof item.model !== 'string' ||
            item.model.length > 200
        )
            throw new Error();
        if (process.platform === 'win32') {
            if (
                !/^\\\\\.\\pipe\\mixtape-vscode-[a-f0-9]{32}$/.test(
                    item.endpoint,
                )
            )
                throw new Error();
        } else {
            if (
                !isAbsolute(item.endpoint) ||
                item.endpoint !== join(dirname(path), 'bridge.sock')
            )
                throw new Error();
            const socket = await lstat(item.endpoint);
            if (!socket.isSocket() || !privateStat(socket)) throw new Error();
        }
        return {
            version: 1,
            endpoint: item.endpoint,
            token: item.token,
            workspace,
            model: item.model,
        };
    } finally {
        await file.close();
    }
}

/** Explicit opt-in only. The descriptor contains IPC authentication, never a provider token. */
export async function analyzeVsCode(
    report: RunReport,
    options: VsCodeConnection,
    signal: AbortSignal,
): Promise<string> {
    try {
        if (signal.aborted || !isRunReport(report)) throw new Error();
        const workspace = await realpath(options.workspace ?? process.cwd());
        const descriptor = await connection(
            resolve(options.connectionFile),
            workspace,
        );
        if (signal.aborted) throw new Error();
        const socket = createConnection(descriptor.endpoint);
        socket.on('error', () => {});
        const cancel = () => socket.destroy();
        signal.addEventListener('abort', cancel, { once: true });
        // A fixed bound also protects callers that do not use the integration timeout wrapper.
        const timer = setTimeout(cancel, 120_000);
        timer.unref();
        try {
            const id = randomUUID();
            const challengeFrame = receiveFrame(socket, 1024, signal);
            sendFrame(socket, { version: bridgeVersion, kind: 'hello', id });
            const challenge = record(await challengeFrame);
            if (
                challenge.version !== bridgeVersion ||
                challenge.kind !== 'challenge' ||
                challenge.id !== id ||
                typeof challenge.nonce !== 'string' ||
                !/^[a-f0-9]{64}$/.test(challenge.nonce) ||
                !matchesProof(
                    challenge.proof,
                    proof(descriptor.token, `server:${id}:${challenge.nonce}`),
                )
            )
                throw new Error();
            const request = {
                version: bridgeVersion,
                kind: 'analyze',
                id,
                nonce: challenge.nonce,
                proof: requestProof(
                    descriptor.token,
                    id,
                    challenge.nonce,
                    workspace,
                    report,
                ),
                workspace,
                report,
            };
            if (
                Buffer.byteLength(JSON.stringify(request)) + 1 >
                maximumRequestBytes
            )
                throw new Error();
            const responseFrame = receiveFrame(
                socket,
                maximumResponseBytes,
                signal,
            );
            sendFrame(socket, request);
            const result = record(await responseFrame);
            if (
                result.version !== bridgeVersion ||
                result.id !== id ||
                result.kind !== 'result' ||
                typeof result.analysis !== 'string' ||
                !result.analysis.trim() ||
                Buffer.byteLength(result.analysis) > maximumAnalysisBytes ||
                signal.aborted
            )
                throw new Error();
            return result.analysis;
        } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
            socket.destroy();
        }
    } catch {
        throw new Error(
            'VS Code analysis unavailable; reconnect the companion in this workspace',
        );
    }
}
