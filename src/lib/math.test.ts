import assert from 'node:assert';
import { clamp, roundTo } from './math';

describe('lib/math => clamp() =>', () => {
    const min = 5;
    const max = 20;
    const value = (min + max) / 2;

    it('below min should set to min', () => {
        assert.strictEqual(clamp(min - 1, min, max), min);
    });
    it('above max should set to max', () => {
        assert.strictEqual(clamp(max + 1, min, max), max);
    });
    it('in range should be unchanged', () => {
        assert.strictEqual(clamp(value, min, max), value);
    });
    it('should auto-fix reversed limits', () => {
        assert.strictEqual(clamp(min - 1, max, min), min);
        assert.strictEqual(clamp(max + 1, max, min), max);
        assert.strictEqual(clamp(value, max, min), value);
    });
});

describe('lib/math => roundTo() =>', () => {
    it('basic functionality should work', () => {
        assert.strictEqual(roundTo(10.0124, 3), 10.012);
        assert.strictEqual(roundTo(10.0124, 2), 10.01);
        assert.strictEqual(roundTo(10.0124, 0), 10);
        assert.strictEqual(roundTo(12.0124, -1), 10);
    });
});
