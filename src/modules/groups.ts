import { filterObject, dig } from '../lib/object-polyfill';
import type { Accessory, Group } from 'node-tradfri-client';
import { AccessoryTypes } from 'node-tradfri-client';
import { Global as _ } from '../lib/global';
import {
    calcGroupId,
    calcGroupName,
    getInstanceId,
    groupToCommon,
    groupToNative,
    objectDefinitions,
} from '../lib/iobroker-objects';
import { roundTo } from '../lib/math';
import { VirtualGroup } from '../lib/virtual-group';
import { session as $ } from './session';

/* creates or edits an existing <group>-object for a virtual group */
export function extendVirtualGroup(group: VirtualGroup): void {
    const objId = calcGroupId(group);

    if (objId in $.objects) {
        // check if we need to edit the existing object
        const grpObj = $.objects[objId];
        let changed = false;
        // update common part if neccessary
        const newCommon = groupToCommon(group);
        if (JSON.stringify(grpObj.common) !== JSON.stringify(newCommon)) {
            // merge the common objects
            Object.assign(grpObj.common, newCommon);
            changed = true;
        }
        const newNative = groupToNative(group);
        // update native part if neccessary
        if (JSON.stringify(grpObj.native) !== JSON.stringify(newNative)) {
            // merge the native objects
            Object.assign(grpObj.native, newNative);
            changed = true;
        }
        if (changed) {
            void _.adapter.setObjectAsync(objId, grpObj);
        }

        // TODO: Update group states where applicable. See extendGroup for the code
    } else {
        // create new object
        const devObj: ioBroker.Object = {
            _id: objId,
            type: 'channel',
            common: groupToCommon(group),
            native: groupToNative(group),
        };
        void _.adapter.setObjectAsync(objId, devObj);

        // also create state objects, depending on the accessory type
        const stateObjs: Record<string, ioBroker.Object> = {
            state: objectDefinitions.onOff(objId, 'virtual group'),
            whenPowerRestored: objectDefinitions.whenPowerRestored(objId, 'virtual group'),
            transitionDuration: objectDefinitions.transitionDuration(objId, 'virtual group'),
            brightness: objectDefinitions.brightness(objId, 'virtual group'),
            colorTemperature: objectDefinitions.colorTemperature(objId, 'virtual group'),
            color: objectDefinitions.color(objId, 'virtual group'),
            hue: objectDefinitions.hue(objId, 'virtual group'),
            saturation: objectDefinitions.saturation(objId, 'virtual group'),
            position: objectDefinitions.position(objId, 'virtual group'),
            stopBlinds: objectDefinitions.stopBlinds(objId, 'virtual group'),
            fanMode: objectDefinitions.fanMode(objId, 'virtual group'),
            fanSpeed: objectDefinitions.fanSpeed(objId, 'virtual group'),
            statusLEDs: objectDefinitions.statusLEDs(objId, 'virtual group'),
            controlsLocked: objectDefinitions.controlsLocked(objId, 'virtual group'),
        };

        const createObjects = Object.keys(stateObjs).map(key => {
            const obj = stateObjs[key];
            let initialValue = null;
            if (obj.native.path != null) {
                // Object could have a default value, find it
                initialValue = dig<any>(group, obj.native.path);
            }
            // create object and return the promise, so we can wait
            return _.adapter.createOwnStateExAsync(obj._id, obj, initialValue);
        });
        void Promise.all(createObjects);
    }
}

/**
 * Creates a new virtual group with the next free ID and its ioBroker objects
 *
 * @param name The name of the group. Defaults to "virtual group <ID>"
 * @param deviceIDs The instance IDs of the devices in the group
 */
export function addVirtualGroup(name?: string, deviceIDs?: number[]): VirtualGroup {
    // calculate the next ID
    const nextID = Math.max(0, ...Object.keys($.virtualGroups).map(k => +k)) + 1;
    // create the group
    const newGroup = new VirtualGroup(nextID);
    newGroup.name = name || `virtual group ${nextID}`;
    if (deviceIDs) {
        newGroup.deviceIDs = deviceIDs;
    }
    // create the ioBroker objects
    $.virtualGroups[nextID] = newGroup;
    extendVirtualGroup(newGroup);
    if (deviceIDs) {
        updateGroupStates(newGroup);
    }
    return newGroup;
}

/**
 * Changes the name and/or the devices of a virtual group.
 * Invalid values are ignored, like the `editVirtualGroup` message always did.
 *
 * @param group The group to change
 * @param changes The new name and/or the new device IDs (numbers or numeric strings)
 * @param changes.name The new name, ignored if empty
 * @param changes.deviceIDs The new device IDs, ignored if not an array
 */
export function editVirtualGroup(group: VirtualGroup, changes: { name?: unknown; deviceIDs?: unknown }): void {
    // Update the device ids
    if (changes.deviceIDs != null && Array.isArray(changes.deviceIDs)) {
        group.deviceIDs = (changes.deviceIDs as (string | number)[])
            .map(d => parseInt(d as string, 10))
            .filter(d => !isNaN(d));
    }
    // Change the name
    if (typeof changes.name === 'string' && changes.name.length > 0) {
        group.name = changes.name;
    }

    // save the changes
    extendVirtualGroup(group);
    updateGroupStates(group);
}

/**
 * Deletes a virtual group with all its ioBroker objects
 *
 * @param group The group to delete
 */
export async function deleteVirtualGroup(group: VirtualGroup): Promise<void> {
    await _.adapter.delObjectAsync(calcGroupName(group), { recursive: true });
    delete $.virtualGroups[group.instanceId];
}

/* creates or edits an existing <group>-object for a group */
export function extendGroup(group: Group): void {
    const objId = calcGroupId(group);

    if (objId in $.objects) {
        // check if we need to edit the existing object
        const grpObj = $.objects[objId];
        let changed = false;
        // update common part if neccessary
        const newCommon = groupToCommon(group);
        if (JSON.stringify(grpObj.common) !== JSON.stringify(newCommon)) {
            // merge the common objects
            Object.assign(grpObj.common, newCommon);
            changed = true;
        }
        const newNative = groupToNative(group);
        // update native part if neccessary
        if (JSON.stringify(grpObj.native) !== JSON.stringify(newNative)) {
            // merge the native objects
            Object.assign(grpObj.native, newNative);
            changed = true;
        }
        if (changed) {
            void _.adapter.setObjectAsync(objId, grpObj);
        }

        // ====

        // from here we can update the states
        // filter out the ones belonging to this device with a property path
        const stateObjs = filterObject($.objects, obj => obj._id.startsWith(objId) && obj.native && obj.native.path);
        // for each property try to update the value
        for (const [id, obj] of Object.entries(stateObjs)) {
            try {
                // Object could have a default value, find it
                let newValue = dig(group, obj.native.path);
                if (typeof newValue === 'function') {
                    continue;
                }
                const roundToDigits = _.adapter.config.roundToDigits;
                if (typeof roundToDigits === 'number' && typeof newValue === 'number') {
                    newValue = roundTo(newValue, roundToDigits);
                }
                void _.adapter.setStateAsync(id, (newValue as any) ?? null, true);
            } catch {
                /* skip this value */
            }
        }
    } else {
        // create new object
        const devObj: ioBroker.Object = {
            _id: objId,
            type: 'channel',
            common: groupToCommon(group),
            native: groupToNative(group),
        };
        void _.adapter.setObjectAsync(objId, devObj);

        // also create state objects, depending on the accessory type
        const stateObjs: Record<string, ioBroker.Object> = {
            activeScene: objectDefinitions.activeScene(objId, 'group'),
            state: objectDefinitions.onOff(objId, 'group'),
            transitionDuration: objectDefinitions.transitionDuration(objId, 'group'),
            brightness: objectDefinitions.brightness(objId, 'group'),
            colorTemperature: objectDefinitions.colorTemperature(objId, 'group'),
            color: objectDefinitions.color(objId, 'group'),
            hue: objectDefinitions.hue(objId, 'group'),
            saturation: objectDefinitions.saturation(objId, 'group'),
            position: objectDefinitions.position(objId, 'group'),
            stopBlinds: objectDefinitions.stopBlinds(objId, 'group'),
        };

        const createObjects = Object.keys(stateObjs).map(key => {
            const obj = stateObjs[key];
            let initialValue = null;
            if (obj.native.path != null) {
                // Object could have a default value, find it
                initialValue = dig<any>(group, obj.native.path);
            }
            // create object and return the promise, so we can wait
            return _.adapter.createOwnStateExAsync(obj._id, obj, initialValue);
        });
        void Promise.all(createObjects);
    }
}

/** Returns the only value in the given array if they are all the same, otherwise null */
function getCommonValue<T>(arr: T[]): T | null {
    for (let i = 1; i < arr.length; i++) {
        if (arr[i] !== arr[i - 1]) {
            return null;
        }
    }
    return arr[0];
}

// The adapter's own timers are cleared automatically when the adapter is unloaded
const updateTimers: Record<string, ioBroker.Timeout | undefined> = {};
function debounce(id: string, action: () => Promise<void>, timeout: number): void {
    // clear existing timeouts
    if (id in updateTimers) {
        _.adapter.clearTimeout(updateTimers[id]);
    }
    // set a new debounce timer
    updateTimers[id] = _.adapter.setTimeout(() => {
        delete updateTimers[id];
        action().catch(e => _.log(`Cannot update the group state ${id}: ${(e as Error).message}`, 'warn'));
    }, timeout);
}

async function updateGroupState(id: string, value: string | number | boolean | ioBroker.State | null): Promise<void> {
    const curState = await _.adapter.getStateAsync(id);
    if (curState != null && value == null) {
        await _.adapter.delStateAsync(id);
    } else if (curState !== value) {
        const roundToDigits = _.adapter.config.roundToDigits;
        if (typeof roundToDigits === 'number' && typeof value === 'number') {
            value = roundTo(value, roundToDigits);
        }
        await _.adapter.setStateAsync(id, (value as any) ?? null, true);
    }
}

/**
 * Updates all group states that are equal for all its devices
 *
 * @param changedAccessory If defined, only update the groups this is a part of.
 * @param changedStateId If defined, only update the corresponding states in the group.
 */
export function updateMultipleGroupStates(changedAccessory?: Accessory, changedStateId?: string): void {
    const groupsToUpdate: (Group | VirtualGroup)[] = Object.values($.groups)
        .map(g => g.group as Group | VirtualGroup)
        .concat(Object.values($.virtualGroups))
        .filter(
            g =>
                changedAccessory == null ||
                (g.deviceIDs != undefined && g.deviceIDs.indexOf(changedAccessory.instanceId) > -1),
        );
    for (const group of groupsToUpdate) {
        updateGroupStates(group, changedStateId);
    }
}

export function updateGroupStates(group: Group | VirtualGroup, changedStateId?: string): void {
    if (group.deviceIDs == null) {
        return;
    }
    const objId = calcGroupId(group);

    const groupBulbs = group.deviceIDs
        .map(id => $.devices[id])
        .filter(a => a != null && a.type === AccessoryTypes.lightbulb)
        .map(a => a.lightList[0]);
    const groupBlinds = group.deviceIDs
        .map(id => $.devices[id])
        .filter(a => a != null && a.type === AccessoryTypes.blind)
        .map(a => a.blindList[0]);
    const groupPlugs = group.deviceIDs
        .map(id => $.devices[id])
        .filter(a => a != null && a.type === AccessoryTypes.plug)
        .map(a => a.plugList[0]);
    const groupAPs = group.deviceIDs
        .map(id => $.devices[id])
        .filter(a => a != null && a.type === AccessoryTypes.airPurifier)
        .map(a => a.airPurifierList[0]);

    // Seperate the bulbs into no spectrum/white spectrum/rgb bulbs
    const whiteSpectrumBulbs = groupBulbs.filter(b => b.spectrum === 'white');
    const rgbBulbs = groupBulbs.filter(b => b.spectrum === 'rgb');

    // we're debouncing the state changes, so group or scene updates don't result in
    // deleting and recreating states
    const debounceTimeout = 250;

    // Try to update the on/off state
    if (groupBulbs.length > 0 && (changedStateId == null || changedStateId.endsWith('lightbulb.state'))) {
        const commonState = getCommonValue(groupBulbs.map(b => b.onOff));
        // TODO: Assigning null is not allowed as per the node-tradfri-client definitions but it works
        group.onOff = commonState!;
        const stateId = `${objId}.state`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the power restored state
    if (
        group instanceof VirtualGroup &&
        groupBulbs.length > 0 &&
        (changedStateId == null || changedStateId.endsWith('lightbulb.whenPowerRestored'))
    ) {
        const commonState = getCommonValue(groupBulbs.map(b => b.whenPowerRestored));
        group.whenPowerRestored = commonState!;
        const stateId = `${objId}.whenPowerRestored`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the brightness state
    if (groupBulbs.length > 0 && (changedStateId == null || changedStateId.endsWith('lightbulb.brightness'))) {
        const commonState = getCommonValue(groupBulbs.map(b => b.dimmer));
        // TODO: Assigning null is not allowed as per the node-tradfri-client definitions but it works
        group.dimmer = commonState!;
        const stateId = `${objId}.brightness`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the colorTemperature state
    if (
        whiteSpectrumBulbs.length > 0 &&
        (changedStateId == null || changedStateId.endsWith('lightbulb.colorTemperature'))
    ) {
        const commonState =
            whiteSpectrumBulbs.length > 0 ? getCommonValue(whiteSpectrumBulbs.map(b => b.colorTemperature)) : null;
        const stateId = `${objId}.colorTemperature`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the color state
    if (rgbBulbs.length > 0 && (changedStateId == null || changedStateId.endsWith('lightbulb.color'))) {
        const commonState = rgbBulbs.length > 0 ? getCommonValue(rgbBulbs.map(b => b.color)) : null;
        const stateId = `${objId}.color`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the hue state
    if (rgbBulbs.length > 0 && (changedStateId == null || changedStateId.endsWith('lightbulb.hue'))) {
        const commonState = rgbBulbs.length > 0 ? getCommonValue(rgbBulbs.map(b => b.hue)) : null;
        const stateId = `${objId}.hue`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the saturation state
    if (rgbBulbs.length > 0 && (changedStateId == null || changedStateId.endsWith('lightbulb.saturation'))) {
        const commonState = rgbBulbs.length > 0 ? getCommonValue(rgbBulbs.map(b => b.saturation)) : null;
        const stateId = `${objId}.saturation`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the position state
    if (groupBlinds.length > 0 && (changedStateId == null || changedStateId.endsWith('blind.position'))) {
        const commonState = groupBlinds.length > 0 ? getCommonValue(groupBlinds.map(b => b.position)) : null;
        // TODO: Assigning null is not allowed as per the node-tradfri-client definitions but it works
        group.position = commonState!;
        const stateId = `${objId}.position`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the plug on/off state
    if (groupPlugs.length > 0 && (changedStateId == null || changedStateId.endsWith('plug.state'))) {
        const commonState = getCommonValue(groupPlugs.map(p => p.onOff));
        // TODO: Assigning null is not allowed as per the node-tradfri-client definitions but it works
        group.onOff = commonState!;
        const stateId = `${objId}.state`;
        debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
    }
    // Try to update the air purifier states
    for (const prop of ['fanMode', 'fanSpeed', 'statusLEDs', 'controlsLocked'] as const) {
        if (
            group instanceof VirtualGroup &&
            groupAPs.length > 0 &&
            (changedStateId == null || changedStateId.endsWith(`airPurifier.${prop}`))
        ) {
            const commonState = getCommonValue(groupAPs.map(p => p[prop])) ?? null;
            group[prop] = commonState as any;
            const stateId = `${objId}.${prop}`;
            debounce(stateId, () => updateGroupState(stateId, commonState), debounceTimeout);
        }
    }
}

// gets called when a lightbulb state gets updated
// we use this to sync group states because those are not advertised by the gateway
export function syncGroupsWithState(id: string, state: ioBroker.State | null | undefined): void {
    if (state && state.ack) {
        const instanceId = getInstanceId(id);
        if (instanceId == undefined) {
            return;
        }
        if (instanceId in $.devices && $.devices[instanceId] != null) {
            const accessory = $.devices[instanceId];
            updateMultipleGroupStates(accessory, id);
        }
    }
}
