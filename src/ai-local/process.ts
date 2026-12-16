import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

const byteLimit = 64 * 1024;
const retainedEnvironment = new Set([
    'PATH',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SYSTEMROOT',
    'WINDIR',
    'LANG',
    'LC_ALL',
    'TZ',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'COPILOT_HOME',
    'DBUS_SESSION_BUS_ADDRESS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
]);

/** Keep client-owned login locations, never inherited API keys or runtime loaders. */
export function clientEnvironment(
    directory: string,
    source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const key of Object.keys(source)) {
        if (!retainedEnvironment.has(key.toUpperCase())) continue;
        const value = source[key];
        if (value !== undefined) env[key] = value;
    }
    return {
        ...env,
        TMPDIR: directory,
        TMP: directory,
        TEMP: directory,
        CI: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TERM: 'dumb',
        DO_NOT_TRACK: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    };
}

interface Command {
    executable: string;
    args: readonly string[];
    input: string;
    cwd: string;
    signal: AbortSignal;
}

/** A bounded trusted subprocess, not a sandbox for an installed client. */
export async function runClient(command: Command): Promise<string> {
    if (process.platform === 'win32')
        throw new Error(
            'Local AI CLI unavailable on Windows; use VS Code or an API',
        );
    if (command.signal.aborted) throw new Error('Local AI cancelled');
    if (Buffer.byteLength(command.input) > byteLimit)
        throw new Error('Local AI input exceeds budget');
    return new Promise<string>((resolve, reject) => {
        let output = '';
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let failure: Error | undefined;
        let finished = false;
        let escalation: ReturnType<typeof setTimeout> | undefined;
        let settlement: ReturnType<typeof setTimeout> | undefined;
        let drain: ReturnType<typeof setTimeout> | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        let child: ChildProcessWithoutNullStreams;
        try {
            child = spawn(command.executable, [...command.args], {
                cwd: command.cwd,
                env: clientEnvironment(command.cwd),
                shell: false,
                detached: true,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch {
            reject(new Error('Local AI client unavailable'));
            return;
        }
        const kill = (force: boolean): void => {
            if (!child.pid) return;
            try {
                process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
            } catch {
                /* The process group already exited. */
            }
        };
        const ownerExit = () => kill(true);
        process.once('exit', ownerExit);
        const finish = (code: number | null): void => {
            if (finished) return;
            finished = true;
            command.signal.removeEventListener('abort', abort);
            process.removeListener('exit', ownerExit);
            clearTimeout(escalation);
            clearTimeout(settlement);
            clearTimeout(drain);
            clearTimeout(deadline);
            kill(true);
            child.stdin.destroy();
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            if (failure) reject(failure);
            else if (code !== 0) reject(new Error('Local AI client failed'));
            else resolve(output);
        };
        const fail = (message: string): void => {
            if (finished || failure) return;
            failure = new Error(message);
            child.stdin.destroy();
            kill(false);
            escalation = setTimeout(() => kill(true), 200);
            // An escaped trusted-client descendant may hold inherited pipes.
            // Never let those streams keep reporter cleanup waiting forever.
            settlement = setTimeout(() => finish(null), 600);
        };
        const abort = () => fail('Local AI cancelled');
        command.signal.addEventListener('abort', abort, { once: true });
        // Abort may happen between the initial check and listener registration.
        if (command.signal.aborted) abort();
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (text: string) => {
            stdoutBytes += Buffer.byteLength(text);
            if (stdoutBytes > byteLimit) fail('Local AI output exceeds budget');
            else if (!failure) output += text;
        });
        child.stderr.on('data', (bytes: Buffer) => {
            // Count and discard diagnostics, including authentication details.
            stderrBytes += bytes.byteLength;
            if (stderrBytes > byteLimit)
                fail('Local AI diagnostics exceed budget');
        });
        child.stdin.on('error', () => fail('Local AI input was rejected'));
        child.on('error', () => fail('Local AI client unavailable'));
        child.once('exit', (code) => {
            kill(true);
            drain = setTimeout(() => finish(code), 250);
        });
        child.once('close', finish);
        deadline = setTimeout(() => fail('Local AI timed out'), 120_000);
        if (!failure) child.stdin.end(command.input);
    });
}
