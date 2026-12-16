import assert from 'node:assert';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { detectPlainTextCredentials } from './credentials';

// The same schemes as js-controller's tools.encrypt() / tools.decrypt()
function xor(secret: string, value: string): string {
    let result = '';
    for (let i = 0; i < value.length; i++) {
        result += String.fromCharCode(secret[i % secret.length].charCodeAt(0) ^ value.charCodeAt(i));
    }
    return result;
}

function encrypt(secret: string, value: string): string {
    if (!/^[0-9a-f]{48}$/.test(secret)) {
        return xor(secret, value);
    }
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-192-cbc', Buffer.from(secret, 'hex'), iv);
    const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
    return `$/aes-192-cbc:${iv.toString('hex')}:${encrypted.toString('hex')}`;
}

function decrypt(secret: string, value: string): string {
    if (!value.startsWith('$/aes-192-cbc:') || !/^[0-9a-f]{48}$/.test(secret)) {
        return xor(secret, value);
    }
    const [, iv, text] = value.split(':', 3);
    const decipher = createDecipheriv('aes-192-cbc', Buffer.from(secret, 'hex'), Buffer.from(iv, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(text, 'hex')), decipher.final()]).toString();
}

/** A reproducible secret like the one js-controller creates (24 random bytes as hex) */
function makeSecret(seed: number): string {
    return createHash('sha256').update(String(seed)).digest('hex').slice(0, 48);
}

const PSK_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function makeCredentials(seed: number): { identity: string; psk: string } {
    const hash = createHash('sha256').update(`psk${seed}`).digest();
    let psk = '';
    for (let i = 0; i < 16; i++) {
        psk += PSK_CHARS[hash[i] % PSK_CHARS.length];
    }
    return { identity: `tradfri_${1500000000000 + seed * 7919}`, psk };
}

describe('lib/credentials => detectPlainTextCredentials()', () => {
    const secret = makeSecret(1);
    const plain = { identity: 'tradfri_1612345678901', psk: 'aB3dE6gH9jK2mN5p' };

    it('returns the stored values if they were stored in plain text', () => {
        const decrypted = { identity: decrypt(secret, plain.identity), psk: decrypt(secret, plain.psk) };
        assert.deepStrictEqual(detectPlainTextCredentials(plain, decrypted), plain);
    });

    it('recognizes plain text credentials with any secret', () => {
        for (let i = 0; i < 1000; i++) {
            const s = makeSecret(i);
            const stored = makeCredentials(i);
            const decrypted = { identity: decrypt(s, stored.identity), psk: decrypt(s, stored.psk) };
            assert.deepStrictEqual(detectPlainTextCredentials(stored, decrypted), stored, `secret ${s}`);
        }
    });

    it('returns null if the values are encrypted with AES', () => {
        const stored = { identity: encrypt(secret, plain.identity), psk: encrypt(secret, plain.psk) };
        const decrypted = { identity: decrypt(secret, stored.identity), psk: decrypt(secret, stored.psk) };
        assert.deepStrictEqual(decrypted, plain);
        assert.strictEqual(detectPlainTextCredentials(stored, decrypted), null);
    });

    it('returns null if the values are encrypted with XOR (secret is no hex key)', () => {
        for (const s of ['some old secret', 'Zx9!kq', makeSecret(2).toUpperCase()]) {
            const stored = { identity: encrypt(s, plain.identity), psk: encrypt(s, plain.psk) };
            const decrypted = { identity: decrypt(s, stored.identity), psk: decrypt(s, stored.psk) };
            assert.deepStrictEqual(decrypted, plain);
            assert.strictEqual(detectPlainTextCredentials(stored, decrypted), null, `secret ${s}`);
        }
    });

    it('returns null if there are no credentials yet', () => {
        assert.strictEqual(detectPlainTextCredentials({ identity: '', psk: '' }, { identity: '', psk: '' }), null);
        assert.strictEqual(detectPlainTextCredentials(undefined, { identity: '', psk: '' }), null);
        assert.strictEqual(detectPlainTextCredentials({}, {}), null);
    });

    it('returns null for deleted credentials (encrypted empty strings)', () => {
        const stored = { identity: encrypt(secret, ''), psk: encrypt(secret, '') };
        assert.strictEqual(detectPlainTextCredentials(stored, { identity: '', psk: '' }), null);
    });

    it('takes the other value from the stored ones if only one of them is recognized', () => {
        const stored = { identity: plain.identity, psk: plain.psk };
        // the decrypted PSK happens to be printable
        const decrypted = { identity: decrypt(secret, plain.identity), psk: 'printable' };
        assert.deepStrictEqual(detectPlainTextCredentials(stored, decrypted), plain);
    });

    it('keeps an encrypted value if only the other one is stored in plain text', () => {
        const stored = { identity: plain.identity, psk: encrypt(secret, plain.psk) };
        const decrypted = { identity: decrypt(secret, plain.identity), psk: plain.psk };
        assert.deepStrictEqual(detectPlainTextCredentials(stored, decrypted), plain);
    });
});
