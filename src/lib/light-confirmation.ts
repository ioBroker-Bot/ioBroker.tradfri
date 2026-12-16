/**
 * Checks whether the gateway confirms the changes of a lightbulb and sends them again if the lightbulb did not react (#41).
 *
 * The gateway acknowledges every request, also if a lightbulb misses the command. Only its following report
 * of the lightbulb's values shows whether the lightbulb reacted. On/off and brightness are checked, because the
 * gateway reports them reliably. Colors are not checked: RGB lightbulbs report them in another form.
 */

import type { LightOperation } from 'node-tradfri-client';
import type { LightChanges } from './light-changes';

/** How long to wait for the confirmation of a change, plus the transition time */
export const CONFIRM_TIMEOUT_MS = 3000;

/** How often the changes are sent again at most */
export const MAX_RETRIES = 2;

/** The gateway reports the brightness in steps of 1/254, so it may differ a bit from the requested percentage */
const DIMMER_TOLERANCE = 1;

/** The values of a lightbulb that are checked */
export interface CheckedLightValues {
    onOff?: boolean;
    dimmer?: number;
}

/**
 * Returns the values the lightbulb should report after the changes, or `undefined` if nothing can be checked.
 * The brightness is only checked if the lightbulb is or will be on.
 *
 * @param changes The changes that were sent
 * @param before The values of the lightbulb before the changes were sent
 */
export function getExpectedValues(changes: LightChanges, before: CheckedLightValues): CheckedLightValues | undefined {
    const expected: CheckedLightValues = {};
    if (changes.onOff !== undefined) {
        expected.onOff = changes.onOff;
    }
    const willBeOn = changes.onOff ?? before.onOff;
    if (changes.dimmer !== undefined && willBeOn === true) {
        expected.dimmer = changes.dimmer;
    }
    return Object.keys(expected).length ? expected : undefined;
}

/**
 * Tests whether the reported values of the lightbulb match the expected ones
 *
 * @param actual The values the gateway reported
 * @param expected The expected values
 */
export function matchesExpected(actual: CheckedLightValues, expected: CheckedLightValues): boolean {
    if (expected.onOff !== undefined && actual.onOff !== expected.onOff) {
        return false;
    }
    if (
        expected.dimmer !== undefined &&
        (actual.dimmer === undefined || Math.abs(actual.dimmer - expected.dimmer) > DIMMER_TOLERANCE)
    ) {
        return false;
    }
    return true;
}

/**
 * Returns the operation to send again, or `undefined` if nothing has to be sent again.
 *
 * A value is only sent again if the lightbulb still has the value it had before: then it missed the command.
 * If a value changed to something else, someone else operated the lightbulb in the meantime. Nothing is sent
 * again then, not to undo that change.
 *
 * @param actual The values the gateway reports now
 * @param expected The expected values
 * @param before The values before the changes were sent
 * @param transitionTime The transition time in seconds
 */
export function getRetryOperation(
    actual: CheckedLightValues,
    expected: CheckedLightValues,
    before: CheckedLightValues,
    transitionTime: number,
): LightOperation | undefined {
    const operation: LightOperation = {};
    if (expected.onOff !== undefined && actual.onOff !== expected.onOff) {
        if (actual.onOff !== before.onOff) {
            return undefined;
        }
        operation.onOff = expected.onOff;
    }
    if (
        expected.dimmer !== undefined &&
        (actual.dimmer === undefined || Math.abs(actual.dimmer - expected.dimmer) > DIMMER_TOLERANCE)
    ) {
        if (
            actual.dimmer === undefined ||
            before.dimmer === undefined ||
            Math.abs(actual.dimmer - before.dimmer) > DIMMER_TOLERANCE
        ) {
            return undefined;
        }
        operation.dimmer = expected.dimmer;
        operation.transitionTime = transitionTime;
    }
    return Object.keys(operation).length ? operation : undefined;
}

/** Waits for a report of a device that fulfills a condition */
export interface Confirmation {
    /** Resolves with `true` when a matching report arrived, with `false` after the timeout or when cancelled */
    promise: Promise<boolean>;
    /** Stops waiting */
    cancel(): void;
}

interface Waiter<T> {
    predicate: (device: T) => boolean;
    finish: (confirmed: boolean) => void;
    timer?: unknown;
}

/** Hands the reports of the devices to the ones waiting for them */
export class ConfirmationTracker<T> {
    private readonly waiters = new Map<number, Set<Waiter<T>>>();

    /**
     * @param setTimer Calls the callback after the given time and returns a handle (the adapter's setTimeout)
     * @param clearTimer Cancels a timer (the adapter's clearTimeout)
     */
    constructor(
        private readonly setTimer: (callback: () => void, ms: number) => unknown,
        private readonly clearTimer: (timer: unknown) => void,
    ) {}

    /**
     * Waits for a report of the given device that fulfills the predicate.
     * Register it before the request is sent, so that a quick report is not missed.
     *
     * @param instanceId The instance ID of the device
     * @param predicate The condition the report has to fulfill
     * @param timeoutMs How long to wait
     */
    public wait(instanceId: number, predicate: (device: T) => boolean, timeoutMs: number): Confirmation {
        let resolvePromise!: (confirmed: boolean) => void;
        const promise = new Promise<boolean>(resolve => (resolvePromise = resolve));

        let waiters = this.waiters.get(instanceId);
        if (!waiters) {
            waiters = new Set();
            this.waiters.set(instanceId, waiters);
        }
        const set = waiters;
        const waiter: Waiter<T> = {
            predicate,
            finish: confirmed => {
                if (!set.delete(waiter)) {
                    return;
                }
                if (!set.size && this.waiters.get(instanceId) === set) {
                    this.waiters.delete(instanceId);
                }
                this.clearTimer(waiter.timer);
                resolvePromise(confirmed);
            },
        };
        waiter.timer = this.setTimer(() => waiter.finish(false), timeoutMs);
        set.add(waiter);

        return { promise, cancel: () => waiter.finish(false) };
    }

    /**
     * Is called for every report of a device
     *
     * @param instanceId The instance ID of the device
     * @param device The reported device
     */
    public update(instanceId: number, device: T): void {
        const waiters = this.waiters.get(instanceId);
        if (!waiters) {
            return;
        }
        for (const waiter of [...waiters]) {
            if (waiter.predicate(device)) {
                waiter.finish(true);
            }
        }
    }

    /** The number of devices somebody waits for */
    public get size(): number {
        return this.waiters.size;
    }
}

/**
 * Reads the checked values of a lightbulb
 *
 * @param accessory The accessory of the lightbulb
 */
export function getCheckedValues(
    accessory: { lightList?: { onOff: boolean; dimmer: number }[] } | undefined,
): CheckedLightValues {
    const light = accessory?.lightList?.[0];
    return light ? { onOff: light.onOff, dimmer: light.dimmer } : {};
}
