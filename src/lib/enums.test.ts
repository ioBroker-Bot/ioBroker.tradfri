import assert from 'node:assert';
import type { Enumeration } from './enums';
import { getEnumValueAsName } from './enums';

describe('lib/enums => getEnumValueAsName() =>', () => {
    const theEnum: Enumeration = {
        asdfg: 1234,
        blub: 0x815,
        test: 456,
    };
    const withDupes: Enumeration = {
        asdfg: 1234,
        blub: 0x815,
        test: 456,
        test2: 456,
    };

    it('should map values to names', () => {
        for (const name of Object.keys(theEnum)) {
            assert.strictEqual(getEnumValueAsName(theEnum, theEnum[name]), name);
        }
    });

    it('should return the first key if there are dupes', () => {
        assert.strictEqual(getEnumValueAsName(withDupes, withDupes.test2), 'test');
    });

    it('should return an empty string for non-enum values', () => {
        assert.strictEqual(getEnumValueAsName(theEnum, 0), '');
    });
});
