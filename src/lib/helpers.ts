/** Used for exhaustiveness checks: TypeScript complains if this can be reached with a real value */
export function assertNever(value: never): never {
    throw new Error(`Unexpected value observed: ${String(value)}`);
}
