import assert from 'node:assert';
import type { ChangeBatch, LightChanges } from './light-changes';
import { ChangeCollector, splitLightChanges } from './light-changes';

describe('lib/light-changes => splitLightChanges()', () => {
    it('sends everything in one request without a transition', () => {
        assert.deepStrictEqual(splitLightChanges({ onOff: true, dimmer: 80, color: 'ff0000' }, 0), [
            { onOff: true, color: 'ff0000', dimmer: 80, transitionTime: 0 },
        ]);
        assert.deepStrictEqual(splitLightChanges({ dimmer: 80, hue: 120, saturation: 50 }, 0), [
            { hue: 120, saturation: 50, dimmer: 80, transitionTime: 0 },
        ]);
    });

    it('combines "on" with the color first when there is a transition', () => {
        assert.deepStrictEqual(splitLightChanges({ onOff: true, dimmer: 80, color: 'ff0000' }, 0.5), [
            { onOff: true, color: 'ff0000', transitionTime: 0.5 },
            { dimmer: 80, transitionTime: 0.5 },
        ]);
        assert.deepStrictEqual(splitLightChanges({ onOff: true, colorTemperature: 30, dimmer: 10 }, 1), [
            { onOff: true, colorTemperature: 30, transitionTime: 1 },
            { dimmer: 10, transitionTime: 1 },
        ]);
    });

    it('combines "on" with the brightness if that is the only other change', () => {
        assert.deepStrictEqual(splitLightChanges({ onOff: true, dimmer: 80 }, 0.5), [
            { onOff: true, dimmer: 80, transitionTime: 0.5 },
        ]);
    });

    it('sends every property on its own with a transition and without on/off', () => {
        assert.deepStrictEqual(splitLightChanges({ dimmer: 80, hue: 120, saturation: 50 }, 0.5), [
            { hue: 120, saturation: 50, transitionTime: 0.5 },
            { dimmer: 80, transitionTime: 0.5 },
        ]);
    });

    it('sends "off" last and never combines it', () => {
        assert.deepStrictEqual(splitLightChanges({ onOff: false, dimmer: 0 }, 0), [
            { dimmer: 0, transitionTime: 0 },
            { onOff: false },
        ]);
        assert.deepStrictEqual(splitLightChanges({ onOff: false, color: 'ff0000', dimmer: 20 }, 0.5), [
            { color: 'ff0000', transitionTime: 0.5 },
            { dimmer: 20, transitionTime: 0.5 },
            { onOff: false },
        ]);
    });

    it('sends a single change as before', () => {
        assert.deepStrictEqual(splitLightChanges({ onOff: true }, 0.5), [{ onOff: true }]);
        assert.deepStrictEqual(splitLightChanges({ onOff: true }, 0), [{ onOff: true }]);
        assert.deepStrictEqual(splitLightChanges({ onOff: false }, 0.5), [{ onOff: false }]);
        assert.deepStrictEqual(splitLightChanges({ dimmer: 30 }, 0.5), [{ dimmer: 30, transitionTime: 0.5 }]);
        assert.deepStrictEqual(splitLightChanges({ color: 'efd275' }, 0), [{ color: 'efd275', transitionTime: 0 }]);
    });

    it('returns nothing for no changes', () => {
        assert.deepStrictEqual(splitLightChanges({}, 0), []);
        assert.deepStrictEqual(splitLightChanges({}, 0.5), []);
    });
});

describe('lib/light-changes => ChangeCollector', () => {
    function wait(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function state(val: ioBroker.StateValue): ioBroker.State {
        return { val, ack: false, ts: 0, lc: 0, from: 'test' };
    }

    function createCollector(
        processed: { key: string; batch: ChangeBatch<LightChanges> }[],
        options: { slow?: boolean; errors?: Error[] } = {},
    ): ChangeCollector<LightChanges> {
        return new ChangeCollector<LightChanges>(
            10,
            (callback, ms) => setTimeout(callback, ms),
            async (key, batch) => {
                if (options.slow) {
                    await wait(30);
                }
                if (options.errors && batch.changes.dimmer === -1) {
                    throw new Error('failed');
                }
                processed.push({ key, batch });
            },
            (_key, error) => options.errors?.push(error),
        );
    }

    it('combines the changes of one key that arrive within the delay', async () => {
        const processed: { key: string; batch: ChangeBatch<LightChanges> }[] = [];
        const collector = createCollector(processed);
        collector.add('L-1', { onOff: true }, 'L-1.state', state(true));
        collector.add('L-1', { dimmer: 50 }, 'L-1.brightness', state(50));
        collector.add('L-1', { dimmer: 80 }, 'L-1.brightness', state(80));
        collector.add('L-2', { color: 'ff0000' }, 'L-2.color', state('ff0000'));
        await wait(30);
        await collector.idle();

        assert.strictEqual(processed.length, 2);
        assert.deepStrictEqual(processed[0].batch.changes, { onOff: true, dimmer: 80 });
        assert.deepStrictEqual([...processed[0].batch.states.keys()], ['L-1.state', 'L-1.brightness']);
        assert.strictEqual(processed[0].batch.states.get('L-1.brightness')?.val, 80);
        assert.deepStrictEqual(processed[1].batch.changes, { color: 'ff0000' });
    });

    it('starts a new batch for changes after the delay and keeps the order', async () => {
        const processed: { key: string; batch: ChangeBatch<LightChanges> }[] = [];
        const collector = createCollector(processed, { slow: true });
        collector.add('L-1', { dimmer: 10 }, 'L-1.brightness', state(10));
        await wait(20);
        collector.add('L-1', { dimmer: 20 }, 'L-1.brightness', state(20));
        await wait(20);
        await collector.idle();

        assert.deepStrictEqual(
            processed.map(p => p.batch.changes.dimmer),
            [10, 20],
        );
    });

    it('reports errors and goes on with the next batch', async () => {
        const processed: { key: string; batch: ChangeBatch<LightChanges> }[] = [];
        const errors: Error[] = [];
        const collector = createCollector(processed, { errors });
        collector.add('L-1', { dimmer: -1 }, 'L-1.brightness', state(-1));
        await wait(20);
        collector.add('L-1', { dimmer: 20 }, 'L-1.brightness', state(20));
        await wait(20);
        await collector.idle();

        assert.strictEqual(errors.length, 1);
        assert.deepStrictEqual(
            processed.map(p => p.batch.changes.dimmer),
            [20],
        );
    });
});
