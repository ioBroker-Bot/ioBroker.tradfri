import assert from 'node:assert';
import { bury, dig } from './object-polyfill';

describe('lib/object-polyfill => bury() =>', () => {
    it('should work with nested properties', () => {
        const target = { a: 'a', b: { c: 'c' }, d: 'd' };
        bury(target, 'a', 'A');
        bury(target, 'b.c', 'C');
        const expected = { a: 'A', b: { c: 'C' }, d: 'd' };
        assert.deepStrictEqual(target, expected);
    });

    it('should work with non-existing properties', () => {
        const target = { a: 'a', b: { c: 'c' }, d: 'd' };
        bury(target, 'e', 'E');
        const expected = { a: 'a', b: { c: 'c' }, d: 'd', e: 'E' };
        assert.deepStrictEqual(target, expected);
    });

    it('should work with arrays', () => {
        const target = { a: [{ b: 'b' }, { c: 'c' }] };
        bury(target, 'a.[1].c', 'C');
        bury(target, 'a.[1].d', 'd');
        const expected = { a: [{ b: 'b' }, { c: 'C', d: 'd' }] };
        assert.deepStrictEqual(target, expected);
    });
});

describe('lib/object-polyfill => dig() =>', () => {
    const source = { a: 'A', b: ['B', { c: 'C' }], d: { e: 'E' } };

    it('should find the correct property', () => {
        assert.strictEqual(dig(source, 'a'), 'A');
    });

    it('should work with nested properties', () => {
        assert.strictEqual(dig(source, 'd.e'), 'E');
    });

    it('should work with arrays', () => {
        assert.strictEqual(dig(source, 'b.[0]'), 'B');
        assert.deepStrictEqual(dig(source, 'b.[1]'), { c: 'C' });
    });
});
