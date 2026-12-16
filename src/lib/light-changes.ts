/**
 * Collects the changes of a lightbulb for a short time, so that they are sent to the gateway together (#37).
 *
 * The gateway applies all properties of one request only if there is no transition. With a transition,
 * at least one of several properties gets ignored. On/off has no transition, so it is always combined
 * with one other property: a lightbulb that is turned on with a new color comes on in that color.
 */

import type { LightOperation } from 'node-tradfri-client';

/** How long changes of one lightbulb are collected before they are sent */
export const COLLECT_DELAY_MS = 50;

/** The changes of a lightbulb or of the lightbulbs of a virtual group */
export interface LightChanges {
    onOff?: boolean;
    dimmer?: number;
    color?: string;
    colorTemperature?: number;
    hue?: number;
    saturation?: number;
}

/**
 * The properties that change with a transition, in the order they are sent.
 * The colors come first, so that a lightbulb that is turned on does not show the old color.
 * Hue and saturation are always sent together.
 */
const TRANSITION_PROPERTIES: (keyof LightChanges)[][] = [
    ['color'],
    ['colorTemperature'],
    ['hue', 'saturation'],
    ['dimmer'],
];

/**
 * Splits the collected changes into the operations to send, one request each.
 *
 * - Without a transition, everything is sent in one request.
 * - With a transition, on/off is combined with the first property, every other property is sent on its own.
 * - Turning off is never combined: the other changes are sent first and "off" last, so the lightbulb ends up off.
 *
 * @param changes The collected changes
 * @param transitionTime The transition time in seconds
 */
export function splitLightChanges(changes: LightChanges, transitionTime: number): LightOperation[] {
    const parts: LightOperation[] = [];
    for (const props of TRANSITION_PROPERTIES) {
        const part: Record<string, unknown> = {};
        for (const prop of props) {
            if (changes[prop] !== undefined) {
                part[prop] = changes[prop];
            }
        }
        if (Object.keys(part).length) {
            parts.push({ ...part, transitionTime });
        }
    }

    const onOff = changes.onOff;
    if (onOff === false) {
        return [...parts, { onOff: false }];
    }
    if (transitionTime <= 0) {
        const all: LightOperation = Object.assign({}, ...parts);
        if (onOff === true) {
            all.onOff = true;
        }
        return Object.keys(all).length ? [all] : [];
    }
    if (onOff === true) {
        return parts.length ? [{ onOff: true, ...parts[0] }, ...parts.slice(1)] : [{ onOff: true }];
    }
    return parts;
}

/** A batch of changes of one lightbulb or virtual group */
export interface ChangeBatch<T> {
    /** The collected changes, a later change of the same property wins */
    changes: T;
    /** The states that triggered the changes, with their last value */
    states: Map<string, ioBroker.State>;
}

/**
 * Collects changes per key for a fixed time after the first change and hands them over together.
 * The batches of one key are processed one after another, in the order they were collected.
 */
export class ChangeCollector<T extends object> {
    private readonly pending = new Map<string, ChangeBatch<T>>();
    private readonly running = new Map<string, Promise<void>>();

    /**
     * @param delay How long the changes are collected, in milliseconds
     * @param schedule Calls the callback after the given time (the adapter's setTimeout)
     * @param process Sends one batch
     * @param onError Is called if processing a batch fails
     */
    constructor(
        private readonly delay: number,
        private readonly schedule: (callback: () => void, ms: number) => void,
        private readonly process: (key: string, batch: ChangeBatch<T>) => Promise<void>,
        private readonly onError: (key: string, error: Error) => void,
    ) {}

    /**
     * Adds changes to the batch of the given key and starts collecting if this is the first change
     *
     * @param key Identifies the lightbulb or virtual group
     * @param changes The changes to add
     * @param stateId The state that triggered the changes
     * @param state The new value of that state
     */
    public add(key: string, changes: Partial<T>, stateId: string, state: ioBroker.State): void {
        let batch = this.pending.get(key);
        if (!batch) {
            batch = { changes: {} as T, states: new Map() };
            this.pending.set(key, batch);
            this.schedule(() => this.flush(key), this.delay);
        }
        Object.assign(batch.changes, changes);
        batch.states.set(stateId, state);
    }

    /** Returns a promise that resolves when all batches collected so far are processed */
    public async idle(): Promise<void> {
        while (this.running.size) {
            await Promise.all(this.running.values());
        }
    }

    private flush(key: string): void {
        const batch = this.pending.get(key);
        if (!batch) {
            return;
        }
        this.pending.delete(key);

        const previous = this.running.get(key) ?? Promise.resolve();
        const current = previous
            .then(() => this.process(key, batch))
            .catch((e: Error) => this.onError(key, e))
            .finally(() => {
                if (this.running.get(key) === current) {
                    this.running.delete(key);
                }
            });
        this.running.set(key, current);
    }
}
