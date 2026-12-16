export function str2regex(pattern: string): RegExp {
    return new RegExp(
        pattern
            .replace(/\\/g, '\\\\') // match backslashes literally
            .replace(/\./g, '\\.') // match dots literally
            .replace(/\*/g, '.*') // convert the wildcard to regex
            .replace(/!/g, '?!'), // negative lookahead
    );
}
