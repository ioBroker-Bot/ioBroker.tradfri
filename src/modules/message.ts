import type { Accessory } from 'node-tradfri-client';
import { AccessoryTypes } from 'node-tradfri-client';
import { Global as _ } from '../lib/global';
import type { Device as SendToDevice, Group as SendToGroup } from './communication';
import { addVirtualGroup, deleteVirtualGroup, editVirtualGroup } from './groups';
import { session as $ } from './session';

export const onMessage: ioBroker.MessageHandler = async obj => {
    // The device manager answers these itself: an answer from here would reach the GUI first
    if (obj?.command?.startsWith('dm:')) {
        return;
    }
    // responds to the adapter that sent the original message
    function respond(response: string | Record<string, unknown>): void {
        if (obj.callback) {
            _.adapter.sendTo(obj.from, obj.command, response, obj.callback);
        }
    }
    // some predefined responses so we only have to define them once
    const responses = {
        ACK: { error: null },
        OK: { error: null, result: 'ok' },
        ERROR_UNKNOWN_COMMAND: { error: 'Unknown command!' },
        MISSING_PARAMETER: (paramName: string) => {
            return { error: `missing parameter "${paramName}"!` };
        },
        COMMAND_RUNNING: { error: 'command running' },
        RESULT: (result: unknown) => ({ error: null, result }),
        ERROR: (error: string) => ({ error }),
    };
    // make required parameters easier
    function requireParams(...params: string[]): boolean {
        for (const param of params) {
            if (!(obj.message && Object.prototype.hasOwnProperty.call(obj.message, param))) {
                respond(responses.MISSING_PARAMETER(param));
                return false;
            }
        }
        return true;
    }

    // handle the message
    if (obj) {
        switch (obj.command) {
            case 'request': {
                // custom CoAP request
                // require the path to be given
                if (!requireParams('path')) {
                    return;
                }

                // check the given params
                const params = obj.message;
                params.method = params.method || 'get';
                if (['get', 'post', 'put', 'delete'].indexOf(params.method) === -1) {
                    respond({
                        error: `unsupported request method "${params.method}"`,
                    });
                    return;
                }

                _.log(`custom coap request: ${params.method.toUpperCase()} "${params.path}"`);

                // wait for the CoAP response and respond to the message
                try {
                    const resp = await $.tradfri.request(params.path, params.method, params.payload);
                    respond(responses.RESULT(resp));
                } catch (e) {
                    respond(responses.ERROR((e as Error).message));
                }
                return;
            }

            case 'addVirtualGroup': {
                // create the group and its ioBroker objects
                const newGroup = addVirtualGroup();
                // and return the id
                respond(responses.RESULT(newGroup.instanceId));

                return;
            }

            case 'editVirtualGroup': {
                // require the id to be given
                if (!requireParams('id')) {
                    return;
                }

                // check the given params
                const params = obj.message;
                const id = parseInt(params.id, 10);

                if (!(id in $.virtualGroups)) {
                    respond({ error: `no virtual group with ID ${id} found!` });
                    return;
                }

                // Update the device ids and/or the name and save the changes
                editVirtualGroup($.virtualGroups[id], params);

                respond(responses.OK);
                return;
            }

            case 'deleteVirtualGroup': {
                // require the id to be given
                if (!requireParams('id')) {
                    return;
                }

                // check the given params
                const params = obj.message;
                const id = parseInt(params.id, 10);

                if (!(id in $.virtualGroups)) {
                    respond({ error: `no virtual group with ID ${id} found!` });
                    return;
                }

                await deleteVirtualGroup($.virtualGroups[id]);

                respond(responses.OK);
                return;
            }

            case 'getGroups': {
                // get all groups defined on the gateway
                // check the given params
                const params = obj.message;
                // group type must be "real", "virtual" or "both"
                const groupType = params.type || 'real';
                if (['real', 'virtual', 'both'].indexOf(groupType) === -1) {
                    respond(responses.ERROR(`group type must be "real", "virtual" or "both"`));
                    return;
                }

                const ret: Record<string, SendToGroup> = {};
                if (groupType === 'real' || groupType === 'both') {
                    for (const [id, group] of Object.entries($.groups)) {
                        ret[id] = {
                            id,
                            name: group.group.name,
                            deviceIDs: group.group.deviceIDs,
                            type: 'real',
                        };
                    }
                }
                if (groupType === 'virtual' || groupType === 'both') {
                    for (const [id, group] of Object.entries($.virtualGroups)) {
                        ret[id] = {
                            id,
                            name: group.name || 'Unbenannte Gruppe',
                            deviceIDs: group.deviceIDs || [],
                            type: 'virtual',
                        };
                    }
                }

                respond(responses.RESULT(ret));
                return;
            }

            case 'getDevices': {
                // get all devices defined on the gateway
                // check the given params
                const params = obj.message;
                // device type must be "lightbulb", "plug" or "all"
                const deviceType = params.type || 'all';
                const allowedDeviceTypes = ['lightbulb', 'plug', 'blind', 'all'];
                if (allowedDeviceTypes.indexOf(deviceType) === -1) {
                    respond(
                        responses.ERROR(
                            `device type must be one of ${allowedDeviceTypes.map(t => `"${t}"`).join(', ')}`,
                        ),
                    );
                    return;
                }

                const ret: Record<string, SendToDevice> = {};
                const predicate = ([, device]: [unknown, Accessory]): boolean =>
                    deviceType === 'all'
                        ? allowedDeviceTypes.indexOf(AccessoryTypes[device.type]) > -1
                        : deviceType === AccessoryTypes[device.type];

                const selectedDevices = Object.entries($.devices).filter(predicate);
                for (const [id, acc] of selectedDevices) {
                    ret[id] = {
                        id,
                        name: acc.name,
                        type: deviceType,
                    };
                }

                respond(responses.RESULT(ret));
                return;
            }

            case 'getDevice': {
                // get preprocessed information about a device
                // require the id to be given
                if (!requireParams('id')) {
                    return;
                }

                // check the given params
                const params = obj.message;
                if (!(params.id in $.devices)) {
                    respond(responses.ERROR(`device with id ${params.id} not found`));
                    return;
                }

                const device = $.devices[params.id];
                // TODO: Do we need more?
                const ret: SendToDevice = {
                    name: device.name,
                    type: AccessoryTypes[device.type], // type as string
                } as any;
                if (ret.type === 'lightbulb') {
                    ret.spectrum = device.lightList[0].spectrum;
                }
                respond(responses.RESULT(ret));
                return;
            }

            default:
                respond(responses.ERROR_UNKNOWN_COMMAND);
                return;
        }
    }
};
