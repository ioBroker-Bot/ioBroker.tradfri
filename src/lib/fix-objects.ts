import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Global as _ } from './global';

/** Reads the instance objects from io-package.json, which lies outside of build/ */
function readInstanceObjects(): ioBroker.Object[] {
    const ioPackage = JSON.parse(readFileSync(join(__dirname, '..', '..', 'io-package.json'), 'utf8')) as {
        instanceObjects?: ioBroker.Object[];
    };
    return ioPackage.instanceObjects || [];
}

/**
 * Fixes/updates/deletes existing adapter objects,
 * so they don't have to be deleted manually
 */
export async function fixAdapterObjects(): Promise<void> {
    // read all objects, we'll filter them in the fixer functions
    const stateObjs = Object.values(await _.$$(`${_.adapter.namespace}.*`, 'state'));
    // const channelObjs = Object.values(await _.$$(`${_.adapter.namespace}.*`, "channel"));
    // const deviceObjs = Object.values(await _.$$(`${_.adapter.namespace}.*`, "device"));

    await fixBrightnessRange(stateObjs);
    await fixAuthenticationObjects();
    await fixBrightnessRole(stateObjs);
}

/**
 * In v0.5.4, the brightness range was changed from 0..254 to 0..100%
 */
async function fixBrightnessRange(stateObjs: ioBroker.Object[]): Promise<void> {
    const predicate = /(G|VG|L)-\d+\.(lightbulb\.)?brightness$/;
    const fixableObjs = stateObjs.filter(o => predicate.test(o._id));
    for (const obj of fixableObjs) {
        const oldCommon = JSON.stringify(obj.common);
        const newCommon = JSON.stringify({
            // @ts-expect-error This is for compatibility reasons only
            name: 'Brightness',
            ...obj.common,
            min: 0,
            max: 100,
            unit: '%',
        });
        if (oldCommon !== newCommon) {
            obj.common = JSON.parse(newCommon);
            await _.adapter.setForeignObjectAsync(obj._id, obj);
        }
    }
}

/**
 * In v0.6.0, the authentication procedure was changed to no longer
 * store the security code.
 * From v0.6.0-beta2 to -beta3, the info.identity object was removed in favor of config properties.
 */
async function fixAuthenticationObjects(): Promise<void> {
    const identityObj = await _.adapter.getObjectAsync('info.identity');
    if (identityObj != null) {
        await _.adapter.delStateAsync('info.identity');
        await _.adapter.delObjectAsync('info.identity');
    }
}

/**
 * In v1.0.5, the brightness role was changed from "light.dimmer" to "level.dimmer"
 */
async function fixBrightnessRole(stateObjs: ioBroker.Object[]): Promise<void> {
    const predicate = /(G|VG|L)-\d+\.(lightbulb\.)?brightness$/;
    const fixableObjs = stateObjs.filter(o => predicate.test(o._id));
    for (const obj of fixableObjs) {
        const oldCommon = JSON.stringify(obj.common);
        const newCommon = JSON.stringify({
            ...obj.common,
            role: 'level.dimmer',
        });
        if (oldCommon !== newCommon) {
            obj.common = JSON.parse(newCommon);
            await _.adapter.setForeignObjectAsync(obj._id, obj);
        }
    }
}

// Workaround for incomplete adapter upgrades
export async function ensureInstanceObjects(): Promise<void> {
    const instanceObjects = readInstanceObjects();
    if (instanceObjects.length === 0) {
        return;
    }

    // wait for all instance objects to be created
    const setObjects = instanceObjects.map(obj => _.adapter.setObjectNotExistsAsync(obj._id, obj));
    await Promise.all(setObjects);
}
