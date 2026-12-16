import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const directory = fileURLToPath(new URL('./', import.meta.url));
const metadata = JSON.parse(
    await readFile(join(directory, 'package.json'), 'utf8'),
) as {
    name: string;
    version: string;
    publisher: string;
    engines: { vscode: string };
};
assert.match(metadata.name, /^[a-z0-9-]+$/);
assert.match(metadata.publisher, /^[a-z0-9-]+$/);
assert.match(metadata.version, /^\d+\.\d+\.\d+$/);
assert.equal(metadata.engines.vscode, '^1.146.0');
const runtime = [
    'dist/vscode/src/extension.js',
    'dist/vscode/src/bridge.js',
    'dist/vscode/src/model.js',
    'dist/src/ai-vscode/protocol.js',
    'dist/src/integrations/prompt.js',
] as const;
const files = new Map<string, Buffer>();
for (const name of ['package.json', 'README.md', ...runtime]) {
    const bytes = await readFile(join(directory, name));
    assert.ok(
        bytes.length > 0 && bytes.length < 128 * 1024,
        `Extension file exceeds budget: ${name}`,
    );
    if (name.endsWith('.js')) {
        assert.doesNotMatch(
            bytes.toString('utf8'),
            /sourceMappingURL|sourceURL|sourcesContent|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
        );
        assert.doesNotMatch(
            bytes.toString('utf8'),
            /(?:sk-proj-|ghp_|github_pat_)[A-Za-z0-9_-]{20,}/,
        );
    }
    files.set(`extension/${name}`, bytes);
}
files.set(
    'extension/LICENSE',
    await readFile(new URL('../LICENSE', import.meta.url)),
);
files.set(
    '[Content_Types].xml',
    Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="xml" ContentType="text/xml"/><Default Extension="vsixmanifest" ContentType="text/xml"/><Default Extension="" ContentType="text/plain"/></Types>`,
    ),
);
files.set(
    'extension.vsixmanifest',
    Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="${metadata.name}" Version="${metadata.version}" Publisher="${metadata.publisher}"/><DisplayName>Playwright Mixtape AI</DisplayName><Description xml:space="preserve">Explicit workspace-scoped model access for Playwright Mixtape Reporter.</Description><Tags>playwright,testing,ai</Tags><Categories>Testing</Categories><GalleryFlags>Public</GalleryFlags><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${metadata.engines.vscode}"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/></Properties><License>extension/LICENSE</License></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/></Assets></PackageManifest>`,
    ),
);

// Store only the reviewed inventory; do not traverse dependencies or hidden files.
function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++)
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}
const local: Buffer[] = [];
const central: Buffer[] = [];
let offset = 0;
for (const [name, bytes] of files) {
    const filename = Buffer.from(name);
    const crc = crc32(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, bytes);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(0x0314, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(bytes.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, filename);
    offset += header.length + filename.length + bytes.length;
}
const centralBytes = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50);
end.writeUInt16LE(files.size, 8);
end.writeUInt16LE(files.size, 10);
end.writeUInt32LE(centralBytes.length, 12);
end.writeUInt32LE(offset, 16);
const archive = Buffer.concat([...local, centralBytes, end]);
assert.ok(archive.length < 500_000, 'Extension archive exceeds budget');
const target = join(directory, `${metadata.name}-${metadata.version}.vsix`);
const temporary = join(directory, `.mixtape-vsix-${randomUUID()}.tmp`);
try {
    const file = await open(temporary, 'wx', 0o600);
    try {
        await file.writeFile(archive);
        await file.sync();
    } finally {
        await file.close();
    }
    // Replace a destination link instead of following it into another file.
    await rename(temporary, target);
} finally {
    await rm(temporary, { force: true });
}

// Verify both ZIP indexes and every saved entry against the reviewed build.
const actual = await readFile(target);
assert.deepEqual(actual, archive);
const trailer = actual.subarray(-22);
assert.equal(trailer.readUInt32LE(), 0x06054b50);
assert.equal(trailer.readUInt16LE(8), files.size);
assert.equal(trailer.readUInt16LE(10), files.size);
assert.equal(trailer.readUInt32LE(12), centralBytes.length);
assert.equal(trailer.readUInt32LE(16), offset);
let cursor = trailer.readUInt32LE(16);
const seen = new Set<string>();
for (let index = 0; index < files.size; index++) {
    assert.equal(actual.readUInt32LE(cursor), 0x02014b50);
    assert.equal(actual.readUInt16LE(cursor + 8), 0);
    assert.equal(actual.readUInt16LE(cursor + 10), 0);
    const length = actual.readUInt16LE(cursor + 28);
    const name = actual
        .subarray(cursor + 46, cursor + 46 + length)
        .toString('utf8');
    assert.ok(
        !seen.has(name) && files.has(name),
        `Unexpected extension file: ${name}`,
    );
    seen.add(name);
    const start = actual.readUInt32LE(cursor + 42);
    assert.equal(actual.readUInt32LE(start), 0x04034b50);
    assert.equal(actual.readUInt16LE(start + 6), 0);
    assert.equal(actual.readUInt16LE(start + 8), 0);
    assert.equal(actual.readUInt16LE(start + 26), length);
    assert.equal(
        actual.subarray(start + 30, start + 30 + length).toString('utf8'),
        name,
    );
    const size = actual.readUInt32LE(cursor + 24);
    assert.equal(actual.readUInt32LE(cursor + 20), size);
    assert.equal(actual.readUInt32LE(start + 18), size);
    assert.equal(actual.readUInt32LE(start + 22), size);
    const body = actual.subarray(
        start + 30 + length,
        start + 30 + length + size,
    );
    assert.equal(actual.readUInt32LE(start + 14), crc32(body));
    assert.equal(actual.readUInt32LE(cursor + 16), crc32(body));
    assert.deepEqual(
        body,
        files.get(name),
        `Extension differs from reviewed build: ${name}`,
    );
    cursor += 46 + length;
}
assert.equal(cursor, actual.length - 22);
console.log(
    `Verified local VSIX: ${metadata.name}-${metadata.version}.vsix (${files.size} files; SHA-256 ${createHash('sha256').update(actual).digest('hex')}). Not installed or published.`,
);
