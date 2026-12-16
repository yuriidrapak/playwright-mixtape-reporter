import { spawn, spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import { constants } from 'node:os';

const [columns, rows, timeout, marker, executable, ...args] =
    process.argv.slice(2);
if (
    !executable ||
    !marker ||
    !columns ||
    !rows ||
    !timeout ||
    ![columns, rows, timeout].every(
        (value) => /^\d+$/.test(value) && Number(value) > 0,
    )
)
    throw new Error('Invalid terminal capture command');

const configured = spawnSync('stty', ['-echo', 'rows', rows, 'cols', columns], {
    stdio: 'inherit',
    timeout: 1000,
});
if (configured.error || configured.status !== 0)
    throw new Error('Unable to configure capture terminal');

await new Promise<void>((resolve) => {
    let finished = false;
    let stopped: number | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    let settlement: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals): void => {
        if (!child.pid) return;
        try {
            process.kill(-child.pid, signal);
        } catch {
            /* The owned group already exited. */
        }
    };
    const ownerExit = () => kill('SIGKILL');
    const finish = (code: number): void => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        clearTimeout(escalation);
        clearTimeout(settlement);
        for (const signal of signals) process.removeListener(signal, interrupt);
        process.removeListener('exit', ownerExit);
        kill('SIGKILL');
        child.unref();
        process.exitCode = stopped ?? code;
        resolve();
    };
    const stop = (code: number): void => {
        if (finished || stopped !== undefined) return;
        stopped = code;
        kill('SIGTERM');
        escalation = setTimeout(() => kill('SIGKILL'), 200);
        settlement = setTimeout(() => finish(code), 600);
    };
    const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
    const interrupt = (signal: NodeJS.Signals) =>
        stop(128 + (constants.signals[signal] ?? 1));
    for (const signal of signals) process.on(signal, interrupt);
    // Announce the owner before the command can write any terminal output.
    writeSync(1, `\0${marker}:${process.pid}\0`);
    const child = spawn(executable, args, {
        detached: true,
        shell: false,
        stdio: 'inherit',
    });
    process.once('exit', ownerExit);
    const deadline = setTimeout(() => stop(124), Number(timeout));
    child.once('error', () => finish(1));
    child.once('exit', (code, signal) =>
        finish(code ?? 128 + (signal ? constants.signals[signal] : 1)),
    );
});
