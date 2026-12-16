import assert from 'node:assert';
import { except, firstOrDefault, intersect, range } from './array-extensions';

describe('lib/array-extensions => except() =>', () => {
    it('should work for b[] ⊆ a[]', () => {
        const a = [1, 3, 5, 7, 8];
        const b = [1, 5, 8];
        const expected = [3, 7];
        assert.deepStrictEqual(except(a, b), expected);
    });

    it('should work for b[] ⊊ a[]', () => {
        const a = [1, 3, 5, 7, 8];
        const b = [1, 5, 8, 9, 11];
        const expected = [3, 7];
        assert.deepStrictEqual(except(a, b), expected);
    });

    it('should work for b[] ⊇ a[]', () => {
        const b = [1, 3, 5, 7, 8];
        const a = [1, 5, 8];
        const expected = [] as number[];
        assert.deepStrictEqual(except(a, b), expected);
    });

    it('should work for empty arrays', () => {
        const a = [1, 5, 8];
        const b = [] as number[];
        const c = [4, 5, 6];
        assert.deepStrictEqual(except(a, b), a);
        assert.deepStrictEqual(except(b, c), b);
        assert.deepStrictEqual(except(c, b), c);
        assert.deepStrictEqual(except(b, b), b);
    });

    it('should work for unordered arrays', () => {
        const a = [11, 5, 8];
        const b = [7, 8, 5];
        const expected = [11];
        assert.deepStrictEqual(except(a, b), expected);
    });
});

describe('lib/array-extensions => intersect() =>', () => {
    it('should work for b[] ⊆ a[]', () => {
        const a = [1, 3, 5, 7, 8];
        const b = [1, 5, 8];
        const expected = b;
        assert.deepStrictEqual(intersect(a, b), expected);
    });

    it('should work for b[] ⊊ a[]', () => {
        const a = [1, 3, 5, 7, 8];
        const b = [1, 5, 8, 9, 11];
        const expected = [1, 5, 8];
        assert.deepStrictEqual(intersect(a, b), expected);
    });

    it("shouldn't depend on the argument order", () => {
        const a = [1, 3, 5, 7, 8];
        const b = [1, 5, 8, 9, 11];
        const expected = [1, 5, 8];
        assert.deepStrictEqual(intersect(a, b), expected);
        assert.deepStrictEqual(intersect(a, b), intersect(b, a));
    });

    it('should work for empty arrays', () => {
        const a = [1, 5, 8];
        const b = [] as number[];
        const c = [4, 5, 6];
        assert.deepStrictEqual(intersect(a, b), []);
        assert.deepStrictEqual(intersect(b, c), []);
        assert.deepStrictEqual(intersect(c, b), []);
        assert.deepStrictEqual(intersect(b, b), []);
    });
});

describe('lib/array-extensions => range() =>', () => {
    it('should work', () => {
        assert.deepStrictEqual(range(1, 7), [1, 2, 3, 4, 5, 6, 7]);
    });
    it('should work for negative values', () => {
        assert.deepStrictEqual(range(-2, 2), [-2, -1, 0, 1, 2]);
    });

    it('should work for reversed min/max', () => {
        assert.deepStrictEqual(range(4, 1), [1, 2, 3, 4]);
    });

    it('should work for min = max', () => {
        assert.deepStrictEqual(range(1, 1), [1]);
    });
});

describe('lib/array-extensions => firstOrDefault() =>', () => {
    const source = [1, 2, 3, 4, 5];

    it('should return the first value found', () => {
        assert.strictEqual(
            firstOrDefault(source, i => i > 3),
            4,
        );
    });
    it('should return null if no match is found', () => {
        assert.strictEqual(
            firstOrDefault(source, i => i > 6),
            null,
        );
    });
});
