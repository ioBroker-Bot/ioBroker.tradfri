'use strict';
const path = require('node:path');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { tests } = require('@iobroker/testing');

const INSTANCE_ID = 'system.adapter.tradfri.0';
const IDENTITY = 'tradfri_1612345678901';
const PSK = 'aB3dE6gH9jK2mN5p';

/** The same as js-controller's tools.decrypt(): AES if the value is marked and the secret is a hex key, else XOR */
function decrypt(secret, value) {
    if (!value.startsWith('$/aes-192-cbc:') || !/^[0-9a-f]{48}$/.test(secret)) {
        let result = '';
        for (let i = 0; i < value.length; i++) {
            result += String.fromCharCode(secret[i % secret.length].charCodeAt(0) ^ value.charCodeAt(i));
        }
        return result;
    }
    const [, iv, text] = value.split(':', 3);
    const decipher = crypto.createDecipheriv('aes-192-cbc', Buffer.from(secret, 'hex'), Buffer.from(iv, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(text, 'hex')), decipher.final()]).toString();
}

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('Credentials stored by version 3.1.x', getHarness => {
            it('are stored encrypted on start', async function () {
                this.timeout(60_000);
                const harness = getHarness();

                // 3.1.x stored them in plain text. harness.changeAdapterConfig() would encrypt them
                const obj = await harness.objects.getObjectAsync(INSTANCE_ID);
                assert.deepStrictEqual(obj.encryptedNative, ['identity', 'psk']);
                obj.native.identity = IDENTITY;
                obj.native.psk = PSK;
                obj.native.discoverGateway = false;
                obj.native.host = '127.0.0.1';
                await harness.objects.setObjectAsync(INSTANCE_ID, obj);

                await harness.startAdapterAndWait();

                let native;
                for (let i = 0; i < 80; i++) {
                    native = (await harness.objects.getObjectAsync(INSTANCE_ID)).native;
                    if (native.identity !== IDENTITY) {
                        break;
                    }
                    await new Promise(resolve => setTimeout(resolve, 250));
                }
                assert.notStrictEqual(native.identity, IDENTITY, 'the identity is still stored in plain text');
                assert.notStrictEqual(native.psk, PSK, 'the psk is still stored in plain text');

                const secret = (await harness.objects.getObjectAsync('system.config')).native.secret;
                assert.strictEqual(decrypt(secret, native.identity), IDENTITY);
                assert.strictEqual(decrypt(secret, native.psk), PSK);
            });
        });
    },
});
