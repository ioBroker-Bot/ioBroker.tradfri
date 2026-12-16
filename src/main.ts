import * as utils from '@iobroker/adapter-core';
import type {
    AirPurifier,
    AirPurifierOperation,
    Blind,
    BlindOperation,
    Light,
    LightOperation,
    Plug,
    PlugOperation,
    Scene,
} from 'node-tradfri-client';
import {
    Accessory,
    AccessoryTypes,
    discoverGateway,
    Group,
    TradfriClient,
    TradfriError,
    TradfriErrorCodes,
} from 'node-tradfri-client';

import { normalizeHexColor } from './lib/colors';
import { detectPlainTextCredentials } from './lib/credentials';
import { TradfriDeviceManagement } from './lib/deviceManagement';
import { ensureInstanceObjects, fixAdapterObjects } from './lib/fix-objects';
import { Global as _ } from './lib/global';
import { assertNever } from './lib/helpers';
import {
    calcGroupId,
    calcGroupName,
    calcObjId,
    calcObjName,
    extendDevice,
    getInstanceId,
    getRootId,
    updatePossibleScenes,
} from './lib/iobroker-objects';
import type { ChangeBatch, LightChanges } from './lib/light-changes';
import type { CheckedLightValues, Confirmation } from './lib/light-confirmation';
import {
    CONFIRM_TIMEOUT_MS,
    ConfirmationTracker,
    getCheckedValues,
    getExpectedValues,
    getRetryOperation,
    matchesExpected,
    MAX_RETRIES,
} from './lib/light-confirmation';
import { ChangeCollector, COLLECT_DELAY_MS, splitLightChanges } from './lib/light-changes';
import { clamp, roundTo } from './lib/math';
import { VirtualGroup } from './lib/virtual-group';
import {
    applyCustomObjectSubscriptions,
    applyCustomStateSubscriptions,
    subscribeStates,
} from './modules/custom-subscriptions';
import { extendGroup, syncGroupsWithState, updateGroupStates } from './modules/groups';
import { onMessage } from './modules/message';
import { operateVirtualGroup, renameDevice, renameGroup, stopBlinds } from './modules/operations';
import { session as $ } from './modules/session';

type AnyOperation = LightOperation | BlindOperation | PlugOperation | AirPurifierOperation;

/**
 * Note: the helper modules in `lib/` and `modules/` reach this instance through `Global.adapter`
 * and keep the gateway data in the `session` singleton. Both are module-level, so only one
 * tradfri instance per process is supported (as it always was).
 */
export class TradfriAdapter extends utils.Adapter {
    private connectionAlive = false;
    /** The virtual groups in the device manager of the admin */
    public readonly deviceManagement: TradfriDeviceManagement;
    /** Collects the changes of lightbulbs and virtual groups for a short time, see `light-changes.ts` */
    private readonly lightChanges: ChangeCollector<LightChanges>;
    /** Waits for the reports that confirm the changes of lightbulbs, see `light-confirmation.ts` */
    private readonly confirmations: ConfirmationTracker<Accessory>;
    /** Counts the on/off and brightness commands per lightbulb, so that a retry does not undo a newer command */
    private readonly lightGenerations = new Map<number, number>();

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({ ...options, name: 'tradfri' });

        // Make the adapter instance available to the helper modules
        _.adapter = _.extend(this);

        this.on('ready', () => this.onReady());
        this.on('message', obj => void onMessage(obj));
        this.on('objectChange', (id, obj) => this.onObjectChange(id, obj));
        this.on('stateChange', (id, state) => this.onStateChange(id, state));
        this.on('unload', callback => this.onUnload(callback));

        this.deviceManagement = new TradfriDeviceManagement(this);
        this.lightChanges = new ChangeCollector<LightChanges>(
            COLLECT_DELAY_MS,
            (callback, ms) => this.setTimeout(callback, ms),
            (key, batch) => this.sendLightChanges(key, batch),
            (key, e) => _.log(`Cannot operate ${key}: ${e.message}`, 'error'),
        );
        this.confirmations = new ConfirmationTracker<Accessory>(
            (callback, ms) => this.setTimeout(callback, ms),
            timer => this.clearTimeout(timer as ioBroker.Timeout | undefined),
        );
    }

    private async onReady(): Promise<void> {
        // Fix our adapter objects to repair incompatibilities between versions
        await ensureInstanceObjects();
        await fixAdapterObjects();
        // must run before any other updateConfig(), which would encrypt the garbage
        await this.migratePlainTextCredentials();

        // we're not connected yet!
        await this.setStateAsync('info.connection', false, true);

        // Make sure that the options are filled in
        if (
            !this.config ||
            !(
                ((this.config.host != null && this.config.host !== '') || this.config.discoverGateway) &&
                ((this.config.securityCode != null && this.config.securityCode !== '') ||
                    (this.config.identity != null && this.config.identity !== ''))
            )
        ) {
            this.log.error('Please set the connection params in the adapter options before starting the adapter!');
            return;
        }

        // Load the authentication parameters
        let hostname = this.config.host && this.config.host.toLowerCase();
        const useAutoDiscovery = this.config.discoverGateway;
        const securityCode = this.config.securityCode;
        let identity = this.config.identity;
        let psk = this.config.psk;

        if (useAutoDiscovery) {
            _.log('Discovering the gateway automatically...');
            const discovered = await discoverGateway();
            if (discovered && discovered.addresses.length) {
                _.log(`Found gateway ${discovered.name || 'with unknown name'} at ${discovered.addresses[0]}`);
                hostname = discovered.addresses[0];
            } else {
                _.log('discovery failed!', 'warn');
                if (!hostname) {
                    this.log.error('In order to use this adapter without auto-discovery, please set a hostname!');
                    return;
                }
            }
        }

        // Make sure that the number of decimal places is a number.
        // Older admin versions stored it as a string.
        if (typeof (this.config.roundToDigits as unknown) === 'string') {
            await this.updateConfig({
                roundToDigits: parseInt(this.config.roundToDigits as unknown as string, 10),
            });
        }

        // watch own states
        await this.subscribeStatesAsync('*');
        await this.subscribeObjectsAsync('*');
        // add special watch for lightbulb and blind states, so we can later sync the group states
        subscribeStates(/L-\d+\.lightbulb\./, syncGroupsWithState);
        subscribeStates(/B-\d+\.blind\./, syncGroupsWithState);

        $.tradfri = new TradfriClient(hostname, {
            // node-tradfri-client logs the psk in plain text when it connects
            customLogger: (message: string, level?: ioBroker.LogLevel): void =>
                _.log(message.replace(/psk = \S+/, 'psk = ***'), level),
            watchConnection: true,
        });

        if (identity && identity.length > 0 && psk && psk.length > 0) {
            // connect with previously negotiated identity and psk
            $.tradfri.on('connection failed', (attempt: number, maxAttempts: number) => {
                _.log(
                    `failed connection attempt ${attempt} of ${Number.isFinite(maxAttempts) ? maxAttempts : '∞'}`,
                    'warn',
                );
            });

            try {
                await $.tradfri.connect(identity, psk);
            } catch (e) {
                if (e instanceof TradfriError) {
                    switch (e.code) {
                        case TradfriErrorCodes.ConnectionTimedOut: {
                            _.log(`The gateway ${hostname} is unreachable or did not respond in time!`, 'error');
                            _.log(`Please check your network and adapter settings and restart the adapter!`, 'error');
                            return;
                        }
                        case TradfriErrorCodes.AuthenticationFailed: {
                            _.log(`The stored credentials are no longer valid!`, 'warn');
                            _.log(
                                `The adapter will now restart and re-authenticate! If not, please restart it manually.`,
                                'warn',
                            );
                            await this.updateConfig({
                                identity: '',
                                psk: '',
                            });
                            return;
                        }
                        case TradfriErrorCodes.ConnectionFailed: {
                            _.log(`Could not connect to the gateway ${hostname}!`, 'error');
                            _.log(e.message, 'error');
                            return;
                        }
                    }
                } else {
                    _.log(`Could not connect to the gateway ${hostname}!`, 'error');
                    _.log((e as Error).message, 'error');
                    return;
                }
            }
        } else if (securityCode != null && securityCode.length > 0) {
            // use the security code to create an identity and psk
            try {
                ({ identity, psk } = await $.tradfri.authenticate(securityCode));
                // store it and restart the adapter
                _.log(
                    `The authentication was successful. The adapter should now restart. If not, please restart it manually.`,
                    'info',
                );
                await this.updateConfig({
                    identity,
                    psk,
                });
            } catch (e) {
                if (e instanceof TradfriError) {
                    switch (e.code) {
                        case TradfriErrorCodes.ConnectionTimedOut: {
                            _.log(`The gateway ${hostname} is unreachable or did not respond in time!`, 'error');
                            _.log(`Please check your network and adapter settings and restart the adapter!`, 'error');
                            return;
                        }
                        case TradfriErrorCodes.AuthenticationFailed: {
                            _.log(
                                `The security code is incorrect or something else went wrong with the authentication.`,
                                'error',
                            );
                            _.log(`Please check your adapter settings and restart the adapter!`, 'error');
                            return;
                        }
                        case TradfriErrorCodes.ConnectionFailed: {
                            _.log(`Could not authenticate with the gateway ${hostname}!`, 'error');
                            _.log(e.message, 'error');
                            return;
                        }
                    }
                } else {
                    _.log(`Could not authenticate with the gateway ${hostname}!`, 'error');
                    _.log((e as Error).message, 'error');
                    return;
                }
            }
        }

        // watch the connection
        await this.setStateAsync('info.connection', true, true);
        this.connectionAlive = true;
        $.tradfri
            .on('connection alive', () => {
                if (this.connectionAlive) {
                    return;
                }
                _.log('Connection to gateway reestablished', 'info');
                void this.setState('info.connection', true, true);
                this.connectionAlive = true;
            })
            .on('connection lost', () => {
                if (!this.connectionAlive) {
                    return;
                }
                _.log('Lost connection to gateway', 'warn');
                void this.setState('info.connection', false, true);
                this.connectionAlive = false;
            });

        await this.loadDevices();
        await this.loadGroups();
        await this.loadVirtualGroups();

        $.tradfri
            .on('device updated', device => this.onDeviceUpdated(device))
            .on('device removed', instanceId => void this.onDeviceRemoved(instanceId))
            .on('group updated', group => void this.onGroupUpdated(group))
            .on('group removed', instanceId => void this.onGroupRemoved(instanceId))
            .on('scene updated', (groupId, scene) => this.onSceneUpdated(groupId, scene))
            .on('scene removed', (groupId, instanceId) => this.onSceneRemoved(groupId, instanceId))
            .on('error', error => this.onTradfriError(error));

        void this.observeAll();
    }

    /**
     * Versions up to 3.1.x stored identity and psk in plain text, which js-controller now runs through the
     * legacy XOR decryption. Use the stored values instead and store them encrypted, see `credentials.ts`.
     */
    private async migratePlainTextCredentials(): Promise<void> {
        try {
            const obj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
            const credentials = detectPlainTextCredentials(obj?.native, {
                identity: this.config.identity,
                psk: this.config.psk,
            });
            if (!credentials) {
                return;
            }
            this.config.identity = credentials.identity;
            this.config.psk = credentials.psk;

            this.log.info('The gateway credentials were stored unencrypted and will now be stored encrypted');
            // encrypts the values of `encryptedNative` and restarts the adapter
            await this.updateConfig({ ...credentials });
        } catch (e) {
            this.log.warn(`Could not check the stored credentials: ${(e as Error).message}`);
        }
    }

    private onObjectChange(id: string, obj: ioBroker.Object | null | undefined): void {
        _.log(`{{blue}} object with id ${id} ${obj ? 'updated' : 'deleted'}`, 'debug');

        if (id.startsWith(this.namespace)) {
            // this is our own object.

            if (obj) {
                // first check if we have to modify a device/group/whatever
                const instanceId = getInstanceId(id);
                if (instanceId == undefined) {
                    return;
                }

                if (obj.type === 'device' && instanceId in $.devices && $.devices[instanceId] != null) {
                    // if this device is in the device list, check for changed properties
                    const acc = $.devices[instanceId];
                    if (obj.common && obj.common.name !== acc.name) {
                        // the name has changed, notify the gateway
                        _.log(`the device ${id} was renamed to "${obj.common.name as string}"`);
                        void renameDevice(acc, obj.common.name as string);
                    }
                } else if (obj.type === 'channel' && instanceId in $.groups && $.groups[instanceId] != null) {
                    // if this group is in the groups list, check for changed properties
                    const grp = $.groups[instanceId].group;
                    if (obj.common && obj.common.name !== grp.name) {
                        // the name has changed, notify the gateway
                        _.log(`the group ${id} was renamed to "${obj.common.name as string}"`);
                        void renameGroup(grp, obj.common.name as string);
                    }
                }
                // remember the object
                $.objects[id] = obj;
            } else if (id in $.objects) {
                // object deleted, forget it
                delete $.objects[id];
            }
        }

        // apply additional subscriptions we've defined
        applyCustomObjectSubscriptions(id, obj);
    }

    private async onStateChange(id: string, state: ioBroker.State | null | undefined): Promise<void> {
        if (state) {
            _.log(`{{blue}} state with id ${id} updated: ack=${state.ack}; val=${String(state.val)}`, 'debug');
        } else {
            _.log(`{{blue}} state with id ${id} deleted`, 'debug');
        }

        if (!this.connectionAlive && state && !state.ack && id.startsWith(this.namespace)) {
            _.log('Not connected to the gateway. Cannot send changes!', 'warn');
            return;
        }

        // apply additional subscriptions we've defined
        applyCustomStateSubscriptions(id, state);

        // our own state was changed from within ioBroker, react to it
        if (!state || state.ack || !id.startsWith(this.namespace)) {
            return;
        }

        const stateObj = $.objects[id];
        if (!(stateObj && stateObj.type === 'state' && stateObj.native && stateObj.native.path)) {
            return;
        }

        // get "official" value for the parent object
        const rootId = getRootId(id);
        if (!rootId) {
            return;
        }
        // get the ioBroker object
        const rootObj = $.objects[rootId];
        if (!rootObj) {
            return;
        }

        // for now: handle changes on a case by case basis
        // everything else is too complicated for now
        let val: ioBroker.StateValue | undefined = state.val;
        if (stateObj.common.type === 'number') {
            // node-tradfri-client handles floating point numbers,
            // but we'll round to 2 digits for clarity (or the configured value)
            let roundToDigits = this.config.roundToDigits || 2;
            // don't round the transition duration!
            if (id.endsWith('transitionDuration')) {
                roundToDigits = 2;
            }
            val = roundTo(val as number, roundToDigits);
            if (stateObj.common.min != null) {
                val = Math.max(stateObj.common.min, val);
            }
            if (stateObj.common.max != null) {
                val = Math.min(stateObj.common.max, val);
            }
        }

        try {
            switch (rootObj.native.type) {
                case 'group':
                    await this.onGroupStateChange(id, state, rootObj, val);
                    return;

                case 'virtual group':
                    await this.onVirtualGroupStateChange(id, state, rootObj, val);
                    return;

                default:
                    // accessory
                    await this.onAccessoryStateChange(id, state, rootObj, val);
                    return;
            }
        } catch (e) {
            _.log(`Cannot process the change of ${id}: ${(e as Error).message}`, 'error');
        }
    }

    /** Reads the hue and saturation states next to the given state. Returns undefined if one of them doesn't exist */
    private async getHueAndSaturation(id: string): Promise<{ hue: number; saturation: number } | undefined> {
        // hue and saturation have to be set together
        const prefix = id.substring(0, id.lastIndexOf('.') + 1);
        // Try to read the hue and saturation states. If one of them doesn't exist,
        // we cannot issue a command
        const hueState = await this.getStateAsync(`${prefix}hue`);
        if (hueState == undefined) {
            return;
        }
        const saturationState = await this.getStateAsync(`${prefix}saturation`);
        if (saturationState == undefined) {
            return;
        }
        return {
            hue: hueState.val as number,
            saturation: saturationState.val as number,
        };
    }

    /**
     * Translates the change of a light state into the changes to send.
     * Returns `null` if the value cannot be applied and `undefined` if the state is not collected.
     *
     * @param id The ID of the changed state
     * @param state The changed state. A color is normalized in place, so that the acknowledged value is normalized, too
     * @param val The new value, already rounded and clamped
     * @param spectrum The spectrum of the lightbulb, or "virtual" for a virtual group
     */
    private async getLightChanges(
        id: string,
        state: ioBroker.State,
        val: ioBroker.StateValue | undefined,
        spectrum: Light['spectrum'] | 'virtual',
    ): Promise<LightChanges | null | undefined> {
        if (id.endsWith('.state')) {
            return { onOff: val as boolean };
        }
        if (id.endsWith('.brightness')) {
            return { dimmer: clamp(val as number, 0, 100) };
        }
        if (id.endsWith('.color')) {
            // some white spectrum bulbs still have a "color" state, which is the color temperature
            if (spectrum === 'white') {
                return { colorTemperature: val as number };
            }
            if (spectrum === 'rgb' || spectrum === 'virtual') {
                const color = normalizeHexColor(val as string);
                if (color == null) {
                    return null;
                }
                state.val = color;
                return { color };
            }
            return null;
        }
        if (id.endsWith('.colorTemperature')) {
            if (spectrum !== 'white' && spectrum !== 'virtual') {
                throw new Error('setColorTemperature is only available for white spectrum lightbulbs');
            }
            return { colorTemperature: clamp(val as number, 0, 100) };
        }
        if (/\.(hue|saturation)$/.test(id)) {
            // hue and saturation have to be set together
            return (await this.getHueAndSaturation(id)) ?? null;
        }
        return undefined;
    }

    /**
     * Sends the collected changes of a lightbulb (`L-<id>`) or a virtual group (`VG-<id>`)
     *
     * @param key The object name of the lightbulb or the virtual group
     * @param batch The collected changes
     */
    private async sendLightChanges(key: string, batch: ChangeBatch<LightChanges>): Promise<void> {
        const instanceId = parseInt(key.slice(key.indexOf('-') + 1), 10);
        if (key.startsWith('VG-')) {
            const vGroup = $.virtualGroups[instanceId];
            if (!vGroup) {
                return;
            }
            const transitionTime = await this.getTransitionDuration(vGroup);
            const checks = (vGroup.deviceIDs ?? [])
                .map(id => $.devices[id])
                .filter(device => device?.type === AccessoryTypes.lightbulb)
                .map(device => this.prepareConfirmation(device, batch.changes, transitionTime));
            try {
                for (const operation of splitLightChanges(batch.changes, transitionTime)) {
                    await operateVirtualGroup(vGroup, operation);
                }
            } catch (e) {
                checks.forEach(check => check?.cancel());
                throw e;
            }
            checks.forEach(check => check?.start());
            // the states of virtual groups were acknowledged right away
            return;
        }

        const accessory = $.devices[instanceId];
        if (!accessory) {
            _.log(`The device with ID ${instanceId} was not found!`, 'warn');
            return;
        }
        const transitionTime = await this.getTransitionDuration(accessory);
        const check = this.prepareConfirmation(accessory, batch.changes, transitionTime);
        let sent = false;
        try {
            for (const operation of splitLightChanges(batch.changes, transitionTime)) {
                if (await $.tradfri.operateLight(accessory, operation)) {
                    sent = true;
                }
            }
        } catch (e) {
            check?.cancel();
            throw e;
        }
        // If a request was sent, the gateway reports the new values and the states are acknowledged then.
        // Otherwise nothing changed: acknowledge them now.
        if (!sent) {
            check?.cancel();
            for (const [stateId, state] of batch.states) {
                await this.setStateAsync(stateId, state, true);
            }
            return;
        }
        check?.start();
    }

    /**
     * Starts waiting for the report that confirms the changes of a lightbulb (#41). Call it before sending them.
     * Returns undefined if nothing can be checked. Otherwise call `start()` after sending, which checks the
     * confirmation in the background and sends the changes again if necessary, or `cancel()` if nothing was sent.
     *
     * @param accessory The lightbulb
     * @param changes The changes that are sent
     * @param transitionTime The transition time in seconds
     */
    private prepareConfirmation(
        accessory: Accessory,
        changes: LightChanges,
        transitionTime: number,
    ): { start: () => void; cancel: () => void } | undefined {
        const instanceId = accessory.instanceId;
        if (changes.onOff === undefined && changes.dimmer === undefined) {
            return undefined;
        }
        // a newer command for on/off or the brightness stops the retries of older ones
        const generation = (this.lightGenerations.get(instanceId) ?? 0) + 1;
        this.lightGenerations.set(instanceId, generation);
        // a lightbulb that is not reachable cannot react
        if (!accessory.alive) {
            return undefined;
        }
        const before = getCheckedValues(accessory);
        const expected = getExpectedValues(changes, before);
        if (!expected) {
            return undefined;
        }
        const timeout = CONFIRM_TIMEOUT_MS + transitionTime * 1000;
        const confirmation = this.waitForLight(instanceId, expected, timeout);
        return {
            start: () =>
                void this.confirmLight(instanceId, confirmation, expected, before, transitionTime, generation).catch(
                    (e: Error) => _.log(`Cannot check the lightbulb ${instanceId}: ${e.message}`, 'error'),
                ),
            cancel: () => confirmation.cancel(),
        };
    }

    private waitForLight(instanceId: number, expected: CheckedLightValues, timeout: number): Confirmation {
        return this.confirmations.wait(
            instanceId,
            device => matchesExpected(getCheckedValues(device), expected),
            timeout,
        );
    }

    /**
     * Waits for the confirmation and sends the missed changes again, at most `MAX_RETRIES` times
     *
     * @param instanceId The instance ID of the lightbulb
     * @param confirmation Waits for the first confirmation
     * @param expected The values the lightbulb should report
     * @param before The values the lightbulb had before
     * @param transitionTime The transition time in seconds
     * @param generation The generation of the command, see `lightGenerations`
     */
    private async confirmLight(
        instanceId: number,
        confirmation: Confirmation,
        expected: CheckedLightValues,
        before: CheckedLightValues,
        transitionTime: number,
        generation: number,
    ): Promise<void> {
        const timeout = CONFIRM_TIMEOUT_MS + transitionTime * 1000;
        for (let retry = 1; ; retry++) {
            if (await confirmation.promise) {
                return;
            }
            if (this.lightGenerations.get(instanceId) !== generation) {
                return;
            }
            const accessory = $.devices[instanceId];
            if (!accessory?.alive) {
                return;
            }
            const operation = getRetryOperation(getCheckedValues(accessory), expected, before, transitionTime);
            if (!operation) {
                return;
            }
            const name = calcObjName(accessory);
            if (retry > MAX_RETRIES) {
                _.log(
                    `The lightbulb ${name} did not apply ${JSON.stringify(operation)} after ${MAX_RETRIES} retries`,
                    'warn',
                );
                return;
            }
            _.log(`The lightbulb ${name} did not react, sending ${JSON.stringify(operation)} again`, 'info');
            confirmation = this.waitForLight(instanceId, expected, timeout);
            if (!(await $.tradfri.operateLight(accessory, operation))) {
                confirmation.cancel();
                return;
            }
        }
    }

    private async onGroupStateChange(
        id: string,
        state: ioBroker.State,
        rootObj: ioBroker.Object,
        val: ioBroker.StateValue | undefined,
    ): Promise<void> {
        // read the instanceId and get a reference value
        if (!(rootObj.native.instanceId in $.groups)) {
            _.log(`The group with ID ${rootObj.native.instanceId} was not found!`, 'warn');
            return;
        }
        const group = $.groups[rootObj.native.instanceId].group;
        // if the change was acknowledged, update the state later
        let wasAcked = false;

        if (id.endsWith('.state')) {
            wasAcked = !(await group.toggle(val as boolean));
        } else if (id.endsWith('.brightness')) {
            wasAcked = !(await group.setBrightness(val as number, await this.getTransitionDuration(group)));
        } else if (id.endsWith('.position')) {
            wasAcked = !(await group.setPosition(val as number));
        } else if (id.endsWith('.activeScene')) {
            // turn on and activate a scene
            wasAcked = !(await group.activateScene(val as number));
        } else if (id.endsWith('.color')) {
            // color change is only supported manually, so we operate
            // the virtual state of this group
            const color = normalizeHexColor(val as string);
            if (color != null) {
                state.val = color;
                await operateVirtualGroup(group, {
                    color,
                    transitionTime: await this.getTransitionDuration(group),
                });
                wasAcked = true;
            }
        } else if (id.endsWith('.colorTemperature')) {
            // color change is only supported manually, so we operate
            // the virtual state of this group
            await operateVirtualGroup(group, {
                colorTemperature: val as number,
                transitionTime: await this.getTransitionDuration(group),
            });
            wasAcked = true;
        } else if (/\.(hue|saturation)$/.test(id)) {
            const hueAndSaturation = await this.getHueAndSaturation(id);
            if (hueAndSaturation == undefined) {
                return;
            }
            // color change is only supported manually, so we operate
            // the virtual state of this group
            await operateVirtualGroup(group, {
                ...hueAndSaturation,
                transitionTime: await this.getTransitionDuration(group),
            });
            wasAcked = true;
        } else if (id.endsWith('.transitionDuration')) {
            // this is part of another operation, just ack the state
            wasAcked = true;
        } else if (id.endsWith('.stopBlinds')) {
            // This is a button without feedback, so no need to setState afterwards
            await group.stopBlinds();
        }

        // ack the state if necessary
        if (wasAcked) {
            await this.setStateAsync(id, state, true);
        }
    }

    private async onVirtualGroupStateChange(
        id: string,
        state: ioBroker.State,
        rootObj: ioBroker.Object,
        val: ioBroker.StateValue | undefined,
    ): Promise<void> {
        // find the virtual group instance
        if (!(rootObj.native.instanceId in $.virtualGroups)) {
            _.log(`The virtual group with ID ${rootObj.native.instanceId} was not found!`, 'warn');
            return;
        }
        const vGroup = $.virtualGroups[rootObj.native.instanceId];

        // the light changes are collected for a short time and sent together (#37).
        // The state is acknowledged right away, without waiting for the devices.
        const changes = await this.getLightChanges(id, state, val, 'virtual');
        if (changes !== undefined) {
            if (changes) {
                this.lightChanges.add(calcGroupName(vGroup), changes, id, state);
                await this.setStateAsync(id, state, true);
            }
            return;
        }

        let operation: AnyOperation | undefined;
        let wasAcked = false;

        if (id.endsWith('.position')) {
            operation = {
                position: val as number,
            };
        } else if (id.endsWith('.transitionDuration')) {
            // No operation here, since this is part of another one
            wasAcked = true;
        } else if (id.endsWith('.stopBlinds')) {
            // This is a button without feedback, so no need to setState afterwards
            await stopBlinds(vGroup);
        } else if (id.endsWith('.whenPowerRestored')) {
            operation = {
                whenPowerRestored: val as number,
            };
        } else if (id.endsWith('.fanMode')) {
            operation = {
                fanMode: val as number,
            };
        } else if (id.endsWith('.fanSpeed')) {
            operation = {
                fanSpeed: val as number,
            };
        } else if (id.endsWith('.statusLEDs')) {
            operation = {
                statusLEDs: val as boolean,
            };
        } else if (id.endsWith('.controlsLocked')) {
            operation = {
                controlsLocked: val as boolean,
            };
        }

        // update all devices in this group. The state is acknowledged right away, without waiting for the devices.
        if (operation != null) {
            operateVirtualGroup(vGroup, operation).catch(e =>
                _.log(`Cannot operate the virtual group ${id}: ${(e as Error).message}`, 'error'),
            );
            wasAcked = true;
        }

        // and ack the state change
        if (wasAcked) {
            await this.setStateAsync(id, state, true);
        }
    }

    private async onAccessoryStateChange(
        id: string,
        state: ioBroker.State,
        rootObj: ioBroker.Object,
        val: ioBroker.StateValue | undefined,
    ): Promise<void> {
        if (
            !id.includes('.lightbulb.') &&
            !id.includes('.plug.') &&
            !id.includes('.blind.') &&
            !id.includes('.airPurifier.')
        ) {
            return;
        }
        // read the instanceId and get a reference value
        if (!(rootObj.native.instanceId in $.devices)) {
            _.log(`The device with ID ${rootObj.native.instanceId} was not found!`, 'warn');
            return;
        }
        const accessory = $.devices[rootObj.native.instanceId];
        const light: Light | undefined = accessory.lightList && accessory.lightList[0];
        const plug: Plug | undefined = accessory.plugList && accessory.plugList[0];
        const blind: Blind | undefined = accessory.blindList && accessory.blindList[0];
        const airPurifier: AirPurifier | undefined = accessory.airPurifierList && accessory.airPurifierList[0];
        const specificAccessory = light || plug || blind || airPurifier;
        if (specificAccessory == undefined) {
            _.log(
                `Cannot operate an accessory that is neither a lightbulb nor a plug nor a blind nor an airPurifier!`,
                'warn',
            );
            return;
        }

        // the light changes are collected for a short time and sent together (#37)
        if (light != undefined) {
            const changes = await this.getLightChanges(id, state, val, light.spectrum);
            if (changes !== undefined) {
                if (changes) {
                    this.lightChanges.add(calcObjName(accessory), changes, id, state);
                }
                return;
            }
        }

        // if the change was acknowledged, update the state later
        let wasAcked = false;

        // operate the devices depending on the set state
        // if no request was sent, we can ack the state immediately
        if (id.endsWith('.state')) {
            wasAcked = !(await specificAccessory.toggle(val as boolean));
        } else if (id.endsWith('.brightness')) {
            if (plug != undefined) {
                wasAcked = !(await plug.setBrightness(val as number));
            }
        } else if (id.endsWith('.position')) {
            if (blind != undefined) {
                wasAcked = !(await blind.setPosition(val as number));
            }
        } else if (id.endsWith('.transitionDuration')) {
            // this is part of another operation, just ack the state
            wasAcked = true;
        } else if (id.endsWith('blind.stop')) {
            // This is a button without feedback, so no need to setState afterwards
            await blind?.stop();
        } else if (id.endsWith('.whenPowerRestored')) {
            wasAcked = !(await $.tradfri.operateLight(accessory, {
                whenPowerRestored: val as number,
            }));
        } else if (id.endsWith('.fanMode')) {
            if (airPurifier != undefined) {
                wasAcked = !(await airPurifier.setFanMode(val as number));
            }
        } else if (id.endsWith('.fanSpeed')) {
            if (airPurifier != undefined) {
                wasAcked = !(await airPurifier.setFanSpeed(val as number));
            }
        } else if (id.endsWith('.statusLEDs')) {
            if (airPurifier != undefined) {
                wasAcked = !(await airPurifier.setStatusLEDs(val as boolean));
            }
        } else if (id.endsWith('.controlsLocked')) {
            if (airPurifier != undefined) {
                wasAcked = !(await airPurifier.setControlsLocked(val as boolean));
            }
        }

        // ack the state if necessary
        if (wasAcked) {
            await this.setStateAsync(id, state, true);
        }
    }

    private onUnload(callback: () => void): void {
        // is called when adapter shuts down - callback has to be called under any circumstances!
        try {
            // close the gateway connection
            $.tradfri?.destroy();
            void this.setState('info.connection', false, true);
        } catch {
            // ignore
        }
        callback();
    }

    // ==================================
    // manage devices

    private async observeAll(): Promise<void> {
        try {
            await $.tradfri.observeDevices();
            _.log('received all devices');
            await $.tradfri.observeGroupsAndScenes();
            _.log('received all groups and scenes');
        } catch (e) {
            _.log(`Cannot observe the gateway: ${(e as Error).message}`, 'error');
        }
    }

    private onDeviceUpdated(device: Accessory): void {
        // remember it
        $.devices[device.instanceId] = device;
        // confirm the changes that wait for this report
        this.confirmations.update(device.instanceId, device);
        // create ioBroker device
        void extendDevice(device);
    }

    private async onDeviceRemoved(instanceId: number): Promise<void> {
        if (instanceId in $.devices) {
            // delete ioBroker device
            const deviceName = calcObjName($.devices[instanceId]);
            await this.delObjectAsync(deviceName, { recursive: true });
            delete $.devices[instanceId];
        }
    }

    private async onGroupUpdated(group: Group): Promise<void> {
        // remember the group
        if (!(group.instanceId in $.groups)) {
            // if there's none, create one
            $.groups[group.instanceId] = {
                group: null!, // we'll assign this directly after the if branch
                scenes: {},
            };
        }
        $.groups[group.instanceId].group = group;
        // create ioBroker device
        extendGroup(group);
        // clean up any states that might be incorrectly defined
        updateGroupStates(group);
        // read the transition duration, because the gateway won't report it
        group.transitionTime = await this.getTransitionDuration(group);
    }

    private async onGroupRemoved(instanceId: number): Promise<void> {
        if (instanceId in $.groups) {
            // delete ioBroker group
            const groupName = calcGroupName($.groups[instanceId].group);
            await this.delObjectAsync(groupName, { recursive: true });
            // remove group from dictionary
            delete $.groups[instanceId];
        }
    }

    private onSceneUpdated(groupId: number, scene: Scene): void {
        if (groupId in $.groups) {
            // remember the scene object, so we can later use it as a reference for updates
            $.groups[groupId].scenes[scene.instanceId] = scene;
            // Update the scene dropdown for the group
            void updatePossibleScenes($.groups[groupId]);
        }
    }

    private onSceneRemoved(groupId: number, instanceId: number): void {
        if (groupId in $.groups) {
            const groupInfo = $.groups[groupId];
            // remove scene from dictionary
            if (instanceId in groupInfo.scenes) {
                delete groupInfo.scenes[instanceId];
            }
        }
    }

    private onTradfriError(error: Error): void {
        if (
            error instanceof TradfriError &&
            (error.code === TradfriErrorCodes.NetworkReset || error.code === TradfriErrorCodes.ConnectionTimedOut)
        ) {
            // it's okay, just swallow the error
            return;
        }
        _.log(error.toString(), 'error');
    }

    /**
     * Returns the configured transition duration for an accessory or a group
     */
    private async getTransitionDuration(accessoryOrGroup: Accessory | Group | VirtualGroup): Promise<number> {
        let stateId: string;
        if (accessoryOrGroup instanceof Accessory) {
            switch (accessoryOrGroup.type) {
                case AccessoryTypes.lightbulb:
                    stateId = `${calcObjId(accessoryOrGroup)}.lightbulb.transitionDuration`;
                    break;
                default:
                    return 0; // other accessories have no transition duration
            }
        } else if (accessoryOrGroup instanceof Group || accessoryOrGroup instanceof VirtualGroup) {
            stateId = `${calcGroupId(accessoryOrGroup)}.transitionDuration`;
        } else {
            return assertNever(accessoryOrGroup);
        }

        const ret = await this.getStateAsync(stateId);
        if (ret != null) {
            return ret.val as number;
        }
        return 0.5; // default
    }

    /**
     * Loads defined virtual groups from the ioBroker objects DB
     */
    private async loadVirtualGroups(): Promise<void> {
        // find all defined virtual groups
        const iobObjects = await _.$$(`${this.namespace}.VG-*`, 'channel');
        const groupObjects = Object.values(iobObjects).filter(
            g =>
                g.native != null &&
                g.native.instanceId != null &&
                g.native.deviceIDs != null &&
                g.native.type === 'virtual group',
        );
        // load them into the virtualGroups dict
        for (const g of groupObjects) {
            const id: number = g.native.instanceId;
            const group = new VirtualGroup(id);
            group.deviceIDs = (g.native.deviceIDs as (string | number)[]).map(d => parseInt(d as string, 10));
            group.name = g.common.name as string;
            $.virtualGroups[id] = group;
        }
        // remember the actual objects
        for (const obj of Object.values($.virtualGroups)) {
            const id = calcGroupId(obj);
            $.objects[id] = iobObjects[id];
            // also remember all states
            const stateObjs = await _.$$(`${id}.*`, 'state');
            for (const [sid, sobj] of Object.entries(stateObjs)) {
                $.objects[sid] = sobj;
            }
        }
    }

    /**
     * Loads defined devices from the ioBroker objects DB
     */
    private async loadDevices(): Promise<void> {
        // find all defined devices
        const iobObjects = await _.$$(`${this.namespace}.*`, 'device');
        const deviceObjects = Object.values(iobObjects).filter(d => d.native && d.native.instanceId != null);
        // remember the actual objects
        for (const obj of deviceObjects) {
            $.objects[obj._id] = obj;
            // also remember all states
            const stateObjs = await _.$$(`${obj._id}.*`, 'state');
            for (const [sid, sobj] of Object.entries(stateObjs)) {
                $.objects[sid] = sobj;
            }
        }
    }

    /**
     * Loads defined groups from the ioBroker objects DB
     */
    private async loadGroups(): Promise<void> {
        // find all defined groups
        const iobObjects = await _.$$(`${this.namespace}.G-*`, 'channel');
        const groupObjects = Object.values(iobObjects).filter(
            g => g.native && g.native.instanceId != null && g.native.type === 'group',
        );
        // remember the actual objects
        for (const obj of groupObjects) {
            $.objects[obj._id] = obj;
            // also remember all states
            const stateObjs = await _.$$(`${obj._id}.*`, 'state');
            for (const [sid, sobj] of Object.entries(stateObjs)) {
                $.objects[sid] = sobj;
            }
        }
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new TradfriAdapter(options);
} else {
    // otherwise start the instance directly
    (() => new TradfriAdapter())();
}
