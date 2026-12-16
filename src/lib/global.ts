import { filterObject } from './object-polyfill';

/** The adapter instance with the helper methods added by {@link Global.extend} */
export interface ExtendedAdapter extends ioBroker.Adapter {
    /**
     * Creates or overwrites a state object and sets its initial value
     *
     * @param id The ID of the state
     * @param obj The state object
     * @param initialValue The value to set. Nothing is set if this is null or undefined
     * @param ack The ack flag of the initial value
     */
    createOwnStateExAsync(id: string, obj: ioBroker.Object, initialValue: any, ack?: boolean): Promise<void>;
}

/**
 * Gives the helper modules access to the adapter instance.
 * This is module-level, so only one tradfri instance per process is supported.
 */
export class Global {
    private static _adapter: ExtendedAdapter;
    public static get adapter(): ExtendedAdapter {
        return Global._adapter;
    }
    public static set adapter(adapter: ExtendedAdapter) {
        Global._adapter = adapter;
    }

    /**
     * Adds the helper methods of {@link ExtendedAdapter} to the adapter instance
     *
     * @param adapter The adapter instance
     */
    public static extend(adapter: ioBroker.Adapter): ExtendedAdapter {
        const ret = adapter as ExtendedAdapter;
        ret.createOwnStateExAsync = async (
            id: string,
            obj: ioBroker.Object,
            initialValue: any,
            ack = true,
        ): Promise<void> => {
            await ret.setObjectAsync(id, obj);
            if (initialValue != undefined) {
                await ret.setStateAsync(id, initialValue, ack);
            }
        };

        return ret;
    }

    /**
     * Logs a message with the adapter's logger
     *
     * @param message The message
     * @param level The log level, default is "info"
     */
    public static log(message: string, level: ioBroker.LogLevel = 'info'): void {
        if (!Global.adapter) {
            return;
        }
        if (level === 'silly' && !(level in Global._adapter.log)) {
            level = 'debug';
        }
        Global._adapter.log[level](message);
    }

    /**
     * Shorthand to read several objects
     *
     * @param pattern The pattern of the object IDs, e.g. `tradfri.0.VG-*`
     * @param type The type of the objects
     * @param role Only return objects with this role
     */
    public static async $$(
        pattern: string,
        type: ioBroker.ObjectType,
        role?: string,
    ): Promise<Record<string, ioBroker.Object>> {
        const objects = (await Global._adapter.getForeignObjectsAsync(pattern, type)) as Record<
            string,
            ioBroker.Object
        >;
        if (role) {
            return filterObject(objects, o => o.common.role === role);
        }
        return objects;
    }
}
