import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, readdir, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

interface CapturedChunk {
    at: number;
    text: string;
}
interface TerminalView {
    rows: number;
    open(element: HTMLElement): void;
    write(text: string, complete: () => void): void;
    buffer: {
        active: {
            viewportY: number;
            getLine(
                index: number,
            ): { translateToString(trim: boolean): string } | undefined;
        };
    };
}
type DemoWindow = Window & { demoTerminal?: TerminalView };
interface TerminalModule {
    default: {
        Terminal: new (options: Record<string, unknown>) => TerminalView;
    };
}

// Reuse the terminal renderer bundled with the locked Playwright version.
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const viewer = join(
    dirname(require.resolve('playwright-core/package.json')),
    'lib/vite/traceViewer',
);
const moduleFile = (await readdir(join(viewer, 'assets'))).find((file) =>
    /^xtermModule-.*\.js$/.test(file),
);
const styleFile = (await readdir(viewer)).find((file) =>
    /^xtermModule\..*\.css$/.test(file),
);
if (!moduleFile || !styleFile)
    throw new Error('Locked Playwright terminal assets were not found');

const columns = 120;
const rows = 38;
const capture = (args: readonly string[]): Promise<CapturedChunk[]> =>
    new Promise((resolveCapture, reject) => {
        const helper = `import errno, fcntl, os, pty, struct, subprocess, sys, termios
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', ${rows}, ${columns}, 0, 0))
environment = {key: os.environ[key] for key in ('PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT') if key in os.environ}
environment.update({'CI': '', 'TERM': 'xterm-256color', 'FORCE_COLOR': '1', 'PLAYWRIGHT_MIXTAPE_INTERACTIVE': 'false'})
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, env=environment)
os.close(slave)
try:
    while True:
        try:
            data = os.read(master, 65536)
        except OSError as error:
            if error.errno == errno.EIO: break
            raise
        if not data: break
        os.write(sys.stdout.fileno(), data)
finally:
    os.close(master)
    if child.poll() is None: child.terminate()
    child.wait(timeout=5)
sys.exit(child.returncode)
`;
        const child = spawn(
            'python3',
            ['-c', helper, process.execPath, 'src/demo.ts', ...args],
            {
                cwd: root,
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: 30_000,
            },
        );
        const started = performance.now();
        const chunks: CapturedChunk[] = [];
        let errors = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (text) =>
            chunks.push({ at: performance.now() - started, text }),
        );
        child.stderr.on('data', (text) => {
            errors += text;
        });
        child.once('error', reject);
        child.once('close', (code) => {
            if (code !== 0)
                reject(new Error(`Demo capture failed (${code}): ${errors}`));
            else resolveCapture(chunks);
        });
    });

const server = createServer(async (request, response) => {
    try {
        const pathname = new URL(request.url ?? '/', 'http://127.0.0.1')
            .pathname;
        if (pathname === '/') {
            response
                .writeHead(200, { 'content-type': 'text/html' })
                .end('<!doctype html><html><body></body></html>');
            return;
        }
        const file = resolve(viewer, '.' + pathname);
        if (
            !file.startsWith(viewer + sep) ||
            !['.js', '.css'].includes(extname(file))
        ) {
            response.writeHead(404).end();
            return;
        }
        const body = await readFile(file);
        response
            .writeHead(200, {
                'content-type':
                    extname(file) === '.js' ? 'text/javascript' : 'text/css',
            })
            .end(body);
    } catch {
        response.writeHead(404).end();
    }
});
await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
});
const address = server.address();
if (!address || typeof address === 'string')
    throw new Error('Capture server did not bind a TCP port');
const origin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch();
const output = join(root, 'docs/assets');
const recordings = await mkdtemp(join(tmpdir(), 'mixtape-demo-video-'));
await mkdir(output, { recursive: true });
try {
    const colorful = await capture([
        '--workers=10',
        '--scenario=failed',
        '--ai',
        '--color-mode=color',
    ]);
    const monochrome = await capture([
        '--workers=3',
        '--scenario=failed',
        '--color-mode=bw',
    ]);
    for (const { name, label, chunks, animated } of [
        {
            name: 'live-deck',
            label: 'SIDE A / TEN PARALLEL RUNNERS',
            chunks: colorful.filter((item) => item.at <= 2800),
            animated: false,
        },
        {
            name: 'final-mix',
            label: 'SIDE B / RESULTS + DEMO AI ANALYSIS',
            chunks: colorful,
            animated: false,
        },
        {
            name: 'ci-summary',
            label: 'B-SIDE / PLAIN CI OUTPUT',
            chunks: monochrome,
            animated: false,
        },
        {
            name: 'demo',
            label: 'PRESS PLAY / BOOKING JOURNEYS',
            chunks: colorful,
            animated: true,
        },
    ]) {
        const page = await browser.newPage({
            viewport: animated
                ? { width: 1060, height: 940 }
                : { width: 1440, height: 1100 },
            deviceScaleFactor: 2,
            ...(animated
                ? {
                      recordVideo: {
                          dir: recordings,
                          size: { width: 1060, height: 940 },
                      },
                  }
                : {}),
        });
        page.setDefaultTimeout(10000);
        page.on('pageerror', (error) => console.error(error.message));
        await page.route('**/*', (route) =>
            route
                .request()
                .url()
                .startsWith(origin + '/')
                ? route.continue()
                : route.abort(),
        );
        await page.goto(origin);
        await page.setContent(`<!doctype html><html><head><link rel="stylesheet" href="${origin}/${styleFile}">
<style>
*{box-sizing:border-box}body{margin:0;padding:32px;background:#0e0e19;font-family:Menlo,Consolas,monospace}
.shot{width:fit-content;padding:0 26px 24px;background:#171724;border:1px solid #3b3b57;border-radius:16px;box-shadow:0 18px 70px #0005}
.bar{height:62px;display:flex;align-items:center;gap:8px;color:#a5a4c9;font-size:11px;letter-spacing:1px}
.dot{width:9px;height:9px;border-radius:50%;background:#ff5f57}.dot:nth-child(2){background:#febc2e}.dot:nth-child(3){background:#28c840}
.label{margin-left:18px}.simulated{margin-left:auto;padding-left:34px;color:#77bcb4;font-size:10px;letter-spacing:1px}
#terminal{padding-top:4px}.xterm-viewport{overflow:hidden!important}.xterm .xterm-screen{background:#171724}
</style></head><body><div class="shot"><div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="label">${label}</span><span class="simulated">SIMULATED DEMO · ACTUAL REPORTER OUTPUT</span></div><div id="terminal"></div></div>
</body></html>`);
        await page.evaluate(
            async ({ moduleUrl, columns, rows }) => {
                const { default: xterm } = (await import(
                    moduleUrl
                )) as TerminalModule;
                const host = document.getElementById('terminal');
                if (!host) throw new Error('Terminal element missing');
                const terminal = new xterm.Terminal({
                    cols: columns,
                    rows,
                    fontFamily: 'Menlo, Consolas, monospace',
                    fontSize: 13,
                    lineHeight: 1.35,
                    letterSpacing: 0,
                    convertEol: false,
                    disableStdin: true,
                    scrollback: 1000,
                    theme: {
                        background: '#171724',
                        foreground: '#efefd0',
                        cursor: '#171724',
                    },
                });
                terminal.open(host);
                (window as DemoWindow).demoTerminal = terminal;
            },
            { moduleUrl: `${origin}/assets/${moduleFile}`, columns, rows },
        );
        if (animated)
            await page.evaluate(async (events) => {
                const terminal = (window as DemoWindow).demoTerminal;
                if (!terminal) throw new Error('Terminal not initialized');
                const started = performance.now();
                for (const event of events) {
                    await new Promise<void>((ready) =>
                        setTimeout(
                            ready,
                            Math.max(
                                0,
                                event.at - (performance.now() - started),
                            ),
                        ),
                    );
                    await new Promise<void>((ready) =>
                        terminal.write(event.text, ready),
                    );
                }
            }, chunks);
        await page.evaluate(
            async (text) => {
                const terminal = (window as DemoWindow).demoTerminal;
                if (!terminal) throw new Error('Terminal not initialized');
                await new Promise<void>((ready) => terminal.write(text, ready));
                await document.fonts.ready;
                const buffer = terminal.buffer.active;
                let used = 1;
                for (let row = 0; row < terminal.rows; row++)
                    if (
                        buffer
                            .getLine(buffer.viewportY + row)
                            ?.translateToString(true)
                            .trim()
                    )
                        used = row + 1;
                const screen = document.querySelector('.xterm-screen');
                const host = document.getElementById('terminal');
                if (!screen || !host)
                    throw new Error('Terminal geometry missing');
                const rowHeight =
                    screen.getBoundingClientRect().height / terminal.rows;
                Object.assign(host.style, {
                    height: `${Math.ceil(used * rowHeight + 8)}px`,
                    overflow: 'hidden',
                });
            },
            animated ? '' : chunks.map((item) => item.text).join(''),
        );
        if (!animated)
            await page.locator('.shot').screenshot({
                path: join(output, `${name}.png`),
                animations: 'disabled',
            });
        if (animated) await page.waitForTimeout(1800);
        const video = page.video();
        await page.close();
        if (animated) {
            if (!video) throw new Error('Demo recording was not created');
            await video.saveAs(join(output, 'demo.webm'));
        }
        console.log(
            `Captured docs/assets/${name}.${animated ? 'webm' : 'png'} from src/demo.ts`,
        );
    }
} finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>((ready) => server.close(() => ready()));
    await rm(recordings, { recursive: true, force: true });
}
