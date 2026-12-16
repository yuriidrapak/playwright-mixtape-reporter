import { rm } from 'node:fs/promises';

await rm(new URL('../vscode/dist/', import.meta.url), {
    recursive: true,
    force: true,
});
