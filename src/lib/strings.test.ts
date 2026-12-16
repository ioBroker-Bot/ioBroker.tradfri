import assert from 'node:assert';
import { padStart } from './strings';

describe('lib/strings => padStart() => ', () => {
    it('should return a string padded to the given target length', () => {
        const targetLength = 6;
        const filler = ' ';
        const result = padStart('1234', targetLength, filler);
        assert.strictEqual(result.length, targetLength);
        assert(result.startsWith(filler));
    });
    it('should default to a space as filler', () => {
        assert.strictEqual(padStart('1234', 6, ' '), padStart('1234', 6));
    });
    it('should not alter string longer than the target length', () => {
        assert.strictEqual(padStart('12345678', 6, ' '), '12345678');
    });
    it('should throw on empty fillers', () => {
        assert.throws(() => padStart('1234', 6, ''));
        assert.throws(() => padStart('1234', 6, null as any));
    });
    it('should truncate fillers whose length is not a multiple of the missing length', () => {
        assert.strictEqual(padStart('12345', 8, 'ab'), 'aba12345');
    });
});
