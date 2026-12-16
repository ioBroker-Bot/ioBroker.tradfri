///
/// Provides helper methods for arrays
///

/**
 * Returns the intersection of two numeric arrays.
 * Both arrays are expected to be sorted already
 *
 * @param a The first sorted array
 * @param b The second sorted array
 */
export function intersect(a: number[], b: number[]): number[] {
    let ai = 0;
    let bi = 0;
    const ret = [];

    while (ai < a.length && bi < b.length) {
        if (a[ai] < b[bi]) {
            ai++;
        } else if (a[ai] > b[bi]) {
            bi++;
        } else {
            ret.push(a[ai]);
            ai++;
            bi++;
        }
    }

    return ret;
}

/// Returns the elements that are in a, but not in b
export function except<T>(a: T[], b: T[]): T[] {
    return a.filter(el => b.indexOf(el) === -1);
}

/// Creates an array with all integers from min to max
export function range(min: number, max: number): number[] {
    // Swap the order if necessary
    if (min > max) {
        [max, min] = [min, max];
    }

    const N = max - min + 1;
    return Array.from(new Array(N), (_, index) => index + min);
}

// Returns the first element of an array that matches the given filter
export function firstOrDefault<T>(arr: T[], filter: (item: T) => boolean): T | null {
    for (const item of arr) {
        if (filter(item)) {
            return item;
        }
    }
    return null;
}
