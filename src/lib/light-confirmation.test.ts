import assert from 'node:assert';
import type { CheckedLightValues } from './light-confirmation';
import { ConfirmationTracker, getExpectedValues, getRetryOperation, matchesExpected } from './light-confirmation';

describe('lib/light-confirmation => getExpectedValues()', () => {
    it('checks on/off', () => {
        assert.deepStrictEqual(getExpectedValues({ onOff: true }, { onOff: false }), { onOff: true });
        assert.deepStrictEqual(getExpectedValues({ onOff: false }, { onOff: true, dimmer: 50 }), { onOff: false });
    });

    it('checks the brightness only if the lightbulb is or will be on', () => {
        assert.deepStrictEqual(getExpectedValues({ onOff: true, dimmer: 80 }, { onOff: false }), {
            onOff: true,
            dimmer: 80,
        });
        assert.deepStrictEqual(getExpectedValues({ dimmer: 80 }, { onOff: true, dimmer: 20 }), { dimmer: 80 });
        assert.strictEqual(getExpectedValues({ dimmer: 80 }, { onOff: false, dimmer: 0 }), undefined);
        assert.deepStrictEqual(getExpectedValues({ onOff: false, dimmer: 80 }, { onOff: true }), { onOff: false });
    });

    it('does not check colors', () => {
        assert.strictEqual(getExpectedValues({ color: 'ff0000' }, { onOff: true }), undefined);
        assert.strictEqual(getExpectedValues({ hue: 10, saturation: 20, colorTemperature: 30 }, {}), undefined);
        assert.deepStrictEqual(getExpectedValues({ onOff: true, color: 'ff0000' }, { onOff: false }), {
            onOff: true,
        });
    });
});

describe('lib/light-confirmation => matchesExpected()', () => {
    it('compares on/off exactly', () => {
        assert.strictEqual(matchesExpected({ onOff: true }, { onOff: true }), true);
        assert.strictEqual(matchesExpected({ onOff: false }, { onOff: true }), false);
    });

    it('allows the brightness to differ by 1 %', () => {
        assert.strictEqual(matchesExpected({ onOff: true, dimmer: 79.5 }, { dimmer: 80 }), true);
        assert.strictEqual(matchesExpected({ onOff: true, dimmer: 81 }, { dimmer: 80 }), true);
        assert.strictEqual(matchesExpected({ onOff: true, dimmer: 78 }, { dimmer: 80 }), false);
        assert.strictEqual(matchesExpected({ onOff: true }, { dimmer: 80 }), false);
    });

    it('requires all expected values', () => {
        assert.strictEqual(matchesExpected({ onOff: true, dimmer: 20 }, { onOff: true, dimmer: 80 }), false);
        assert.strictEqual(matchesExpected({ onOff: true, dimmer: 80 }, { onOff: true, dimmer: 80 }), true);
    });
});

describe('lib/light-confirmation => getRetryOperation()', () => {
    const before: CheckedLightValues = { onOff: false, dimmer: 20 };

    it('sends again what the lightbulb missed', () => {
        assert.deepStrictEqual(getRetryOperation(before, { onOff: true }, before, 0.5), { onOff: true });
        assert.deepStrictEqual(
            getRetryOperation({ onOff: true, dimmer: 20 }, { onOff: true, dimmer: 80 }, before, 0.5),
            { dimmer: 80, transitionTime: 0.5 },
        );
        assert.deepStrictEqual(getRetryOperation(before, { onOff: true, dimmer: 80 }, before, 0), {
            onOff: true,
            dimmer: 80,
            transitionTime: 0,
        });
    });

    it('returns nothing if the lightbulb reached the expected values', () => {
        assert.strictEqual(
            getRetryOperation({ onOff: true, dimmer: 80 }, { onOff: true, dimmer: 80 }, before, 0.5),
            undefined,
        );
    });

    it('does not undo a change somebody else made in the meantime', () => {
        // somebody dimmed the lightbulb to 50 % with the remote
        assert.strictEqual(
            getRetryOperation({ onOff: true, dimmer: 50 }, { onOff: true, dimmer: 80 }, before, 0.5),
            undefined,
        );
        // somebody turned the lightbulb off again
        assert.strictEqual(
            getRetryOperation({ onOff: false, dimmer: 20 }, { onOff: true }, { onOff: true, dimmer: 20 }, 0.5),
            undefined,
        );
    });
});

describe('lib/light-confirmation => ConfirmationTracker', () => {
    interface Device {
        onOff: boolean;
    }

    function createTracker(): ConfirmationTracker<Device> {
        return new ConfirmationTracker<Device>(
            (callback, ms) => setTimeout(callback, ms),
            timer => clearTimeout(timer as NodeJS.Timeout),
        );
    }

    it('resolves with true when a matching report arrives', async () => {
        const tracker = createTracker();
        const confirmation = tracker.wait(1, d => d.onOff, 1000);
        tracker.update(1, { onOff: false });
        tracker.update(2, { onOff: true });
        tracker.update(1, { onOff: true });
        assert.strictEqual(await confirmation.promise, true);
        assert.strictEqual(tracker.size, 0);
    });

    it('resolves with false after the timeout', async () => {
        const tracker = createTracker();
        const confirmation = tracker.wait(1, d => d.onOff, 10);
        tracker.update(1, { onOff: false });
        assert.strictEqual(await confirmation.promise, false);
        assert.strictEqual(tracker.size, 0);
    });

    it('resolves with false when cancelled and ignores later reports', async () => {
        const tracker = createTracker();
        const confirmation = tracker.wait(1, d => d.onOff, 1000);
        confirmation.cancel();
        tracker.update(1, { onOff: true });
        assert.strictEqual(await confirmation.promise, false);
        assert.strictEqual(tracker.size, 0);
    });

    it('handles several waiters of one device', async () => {
        const tracker = createTracker();
        const on = tracker.wait(1, d => d.onOff, 1000);
        const off = tracker.wait(1, d => !d.onOff, 20);
        tracker.update(1, { onOff: true });
        assert.strictEqual(await on.promise, true);
        assert.strictEqual(tracker.size, 1);
        assert.strictEqual(await off.promise, false);
        assert.strictEqual(tracker.size, 0);
    });
});
