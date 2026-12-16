export interface Enumeration {
    [id: string]: number;
}

export function getEnumValueAsName(enumeration: Enumeration, value: number): string {
    for (const [id, val] of Object.entries(enumeration)) {
        if (val === value) {
            return id;
        }
    }
    return '';
}
