export type Predicate<T> = (value: T) => boolean;
export type KeyValuePair<T> = [string, T];

// Digs in an object for the property path.
// Example: (obj, "common.asdf.qwer") => obj.common.asdf.qwer
export function dig<T = any>(object: T, path: string): unknown {
    function _dig(obj: any, pathArr: string[]): unknown {
        // are we there yet? then return obj
        if (!pathArr.length) {
            return obj;
        }
        // go deeper
        let propName: string | number = pathArr.shift()!;
        if (/\[\d+\]/.test(propName)) {
            // this is an array index
            propName = +propName.slice(1, -1);
        }
        return _dig(obj[propName], pathArr);
    }
    return _dig(object, path.split('.'));
}

// Buries a property in an object (the opposite of dig)
export function bury<T = any>(object: Record<string, T>, path: string, value: any): void {
    function _bury(obj: Record<string, any>, pathArr: string[]): void {
        // are we there yet? then return obj
        if (pathArr.length === 1) {
            obj[pathArr[0]] = value;
            return;
        }
        // go deeper
        let propName: string | number = pathArr.shift()!;
        if (/\[\d+\]/.test(propName)) {
            // this is an array index
            propName = +propName.slice(1, -1);
        }
        _bury(obj[propName], pathArr);
    }
    _bury(object, path.split('.'));
}

/** Returns a new object that contains only the entries whose value matches the predicate */
export function filterObject<T>(obj: Record<string, T>, predicate: (value: T) => boolean): Record<string, T> {
    return Object.fromEntries(Object.entries(obj).filter(([, value]) => predicate(value)));
}
