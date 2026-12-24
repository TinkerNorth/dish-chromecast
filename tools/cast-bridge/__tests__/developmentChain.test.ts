import { X509Certificate } from 'node:crypto';
import {
    chmodSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadDevelopmentChain } from '../developmentChain.ts';

let state = '';

beforeEach(() => {
    state = mkdtempSync(join(tmpdir(), 'cast-bridge-state-'));
});

afterEach(() => {
    vi.useRealTimers();
    rmSync(state, { force: true, recursive: true });
});

/**
 * Read a file's permission bits.
 * @param path - Path.
 * @returns The bits.
 */
function modeOf(path: string): number {
    return statSync(path).mode & 0o777;
}

describe('development chain', { timeout: 30_000 }, () => {
    test('builds root, intermediate and device, each good for its own part only', async () => {
        const chain = await loadDevelopmentChain(join(state, 'new', 'folder'));
        const root = new X509Certificate(readFileSync(chain.rootPath));
        const intermediate = new X509Certificate(
            chain.credentials.intermediate
        );
        const device = new X509Certificate(chain.credentials.certificate);

        expect(root.subject).toBe('CN=cast-bridge development root');
        expect(root.verify(root.publicKey)).toBe(true);
        expect(chain.rootFingerprint).toBe(root.fingerprint256);
        expect(intermediate.checkIssued(root)).toBe(true);
        expect(intermediate.verify(root.publicKey)).toBe(true);
        expect(device.checkIssued(intermediate)).toBe(true);
        expect(device.verify(intermediate.publicKey)).toBe(true);
        expect([root.ca, intermediate.ca, device.ca]).toEqual([
            true,
            true,
            false
        ]);
        expect(device.checkPrivateKey(chain.credentials.key)).toBe(true);
        expect(device.keyUsage).toEqual(['1.3.6.1.5.5.7.3.2']);

        for (const { publicKey } of [root, intermediate, device]) {
            expect(publicKey.asymmetricKeyType).toBe('rsa');
            expect(publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048);
        }
    });

    test.skipIf(process.platform === 'win32')(
        'keeps the keys for their owner, and tightens what was loosened',
        async () => {
            const { rootPath } = await loadDevelopmentChain(state);
            const folder = dirname(rootPath);
            const keys = readdirSync(folder).filter((name) =>
                name.endsWith('.key')
            );

            expect(keys).toHaveLength(3);
            chmodSync(folder, 0o755);

            for (const key of keys) {
                expect(modeOf(join(folder, key)), key).toBe(0o600);
                chmodSync(join(folder, key), 0o644);
            }

            await loadDevelopmentChain(state);
            expect(modeOf(folder)).toBe(0o700);

            for (const key of keys) {
                expect(modeOf(join(folder, key)), key).toBe(0o600);
            }
        }
    );

    test('is made once and reused, also when two bridges start together', async () => {
        const [first, second] = await Promise.all([
            loadDevelopmentChain(state),
            loadDevelopmentChain(state)
        ]);
        const again = await loadDevelopmentChain(state, 'no-such-openssl');

        expect(second.rootFingerprint).toBe(first.rootFingerprint);
        expect(again.rootFingerprint).toBe(first.rootFingerprint);
        expect(again.credentials.certificate).toEqual(
            first.credentials.certificate
        );
        expect(readdirSync(state)).toEqual(['development-chain']);
    });

    test('leaves nothing behind when it cannot be made', async () => {
        await expect(
            loadDevelopmentChain(state, 'no-such-openssl')
        ).rejects.toThrow('no-such-openssl');
        expect(readdirSync(state)).toEqual([]);
    });

    test('is refused, naming the folder, when it is damaged, mixed up or expired', async () => {
        const { rootPath } = await loadDevelopmentChain(state);
        const folder = dirname(rootPath);
        const device = readFileSync(join(folder, 'device.pem'));

        vi.useFakeTimers({ now: Date.now() + 4000 * 86_400_000 });
        await expect(loadDevelopmentChain(state)).rejects.toThrow('expired');
        vi.useRealTimers();
        writeFileSync(join(folder, 'device.pem'), readFileSync(rootPath));
        await expect(loadDevelopmentChain(state)).rejects.toThrow(folder);
        writeFileSync(join(folder, 'device.pem'), 'x');
        await expect(loadDevelopmentChain(state)).rejects.toThrow(
            'Delete that folder'
        );
        writeFileSync(join(folder, 'device.pem'), device);
        expect((await loadDevelopmentChain(state)).rootPath).toBe(rootPath);
    });
});
