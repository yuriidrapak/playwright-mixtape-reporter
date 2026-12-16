import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { open, readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [mode, ...args] = process.argv.slice(2);
const fixture = fileURLToPath(import.meta.url);

function argument(index: number): string {
    const value = args[index];
    if (!value) throw new Error('Missing synthetic fixture argument');
    return value;
}

function remainAlive(): void {
    process.on('SIGTERM', () => {
        writeFileSync(argument(0) + '.signal', 'SIGTERM', { mode: 0o600 });
    });
    setInterval(() => {}, 1000);
    setTimeout(() => process.exit(0), 30_000);
}

async function publishPid(path: string): Promise<void> {
    const temporary = `${path}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try {
        await file.writeFile(String(process.pid));
    } finally {
        await file.close();
    }
    await rename(temporary, path);
}

if (mode === 'echo') {
    console.log(
        'CAPTURE_META:' +
            JSON.stringify({
                args,
                cwd: process.cwd(),
                tty: process.stdout.isTTY === true,
                stderrTty: process.stderr.isTTY === true,
                columns: process.stdout.columns,
                rows: process.stdout.rows,
            }),
    );
    for (const byte of Buffer.from('Zażółć gęślą jaźń / 京都 / 🎵\n')) {
        process.stdout.write(Buffer.from([byte]));
        await delay(2);
    }
} else if (mode === 'fail') {
    console.log('Synthetic nonzero exit');
    process.exitCode = 7;
} else if (mode === 'marker') {
    await writeFile(argument(0), 'A pre-aborted capture must not write this', {
        mode: 0o600,
        flag: 'wx',
    });
} else if (mode === 'hold' || mode === 'orphan') {
    if (mode === 'hold') remainAlive();
    await publishPid(argument(0));
    const child = spawn(
        process.execPath,
        [fixture, 'descendant', argument(1)],
        {
            stdio: 'inherit',
        },
    );
    child.on('error', (error: Error) => {
        throw error;
    });
    if (mode === 'orphan') {
        let ready = false;
        for (let attempt = 0; attempt < 500; attempt++) {
            try {
                await readFile(argument(1), 'utf8');
                ready = true;
                break;
            } catch (error) {
                if (!(
                    error instanceof Error &&
                    'code' in error &&
                    error.code === 'ENOENT'
                ))
                    throw error;
                await delay(10);
            }
        }
        if (!ready)
            throw new Error('Synthetic descendant did not become ready');
        child.unref();
        process.exit(0);
    }
} else if (mode === 'descendant') {
    remainAlive();
    await publishPid(argument(0));
} else if (mode === 'flood') {
    remainAlive();
    await publishPid(argument(0));
    const block = Buffer.alloc(64 * 1024, 'x');
    const write = (): void => {
        if (process.stdout.write(block)) setImmediate(write);
        else process.stdout.once('drain', write);
    };
    write();
} else {
    throw new Error('Unknown synthetic capture fixture mode');
}
