/**
 * Recognizes gateway credentials that were stored in plain text.
 *
 * `identity` and `psk` are listed in `encryptedNative`: js-controller encrypts them in `updateConfig()`,
 * the admin encrypts them on save, and js-controller decrypts them into `this.config` on start.
 * Versions up to 3.1.x stored them in plain text. On upgrade, js-controller copies `encryptedNative`
 * into the instance object, but leaves the values as they are. Values without the AES prefix are run
 * through the legacy XOR scheme, which turns a plain value into garbage.
 */

/** Prefix of a value that js-controller or the admin encrypted with AES-192-CBC */
const AES_PREFIX = '$/aes-192-cbc:';

/** Characters that the gateway never uses in an identity or a PSK, but that the XOR scheme produces all the time */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f-￿]/;

/** The credentials negotiated with the gateway */
export interface Credentials {
    identity: string;
    psk: string;
}

const KEYS: (keyof Credentials)[] = ['identity', 'psk'];

/**
 * Returns the credentials to use if at least one of them was stored in plain text, otherwise `null`.
 *
 * A stored value counts as plain text if it is printable ASCII while js-controller's decrypted value is
 * not: the identity is `tradfri_<timestamp>` and the PSK is alphanumeric, and XOR with the hex secret
 * turns digits and most lower case letters into control characters. A value is encrypted for sure if
 * it carries the AES prefix or non-printable characters itself. Both values are always stored together,
 * so once one of them is plain text, a value that looks fine either way is taken as plain text, too.
 *
 * @param stored the values as they are stored in `native` of the instance object
 * @param decrypted the values as js-controller decrypted them into `this.config`
 */
export function detectPlainTextCredentials(
    stored: Partial<Record<keyof Credentials, unknown>> | undefined,
    decrypted: Partial<Credentials>,
): Credentials | null {
    const result: Credentials = { identity: decrypted.identity || '', psk: decrypted.psk || '' };
    let found = false;

    for (const key of KEYS) {
        const value = stored?.[key];
        if (typeof value !== 'string' || !value || value.startsWith(AES_PREFIX) || CONTROL_CHARS.test(value)) {
            // empty or encrypted: js-controller decrypted it correctly
            continue;
        }
        if (CONTROL_CHARS.test(decrypted[key] || '')) {
            found = true;
        }
        result[key] = value;
    }

    return found ? result : null;
}
