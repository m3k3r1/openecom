// Small readers for the JSON the data source returns. An answer is `unknown`
// until it is read, and each reader gives null or an empty list for a value
// of another kind, so a field that is missing or renamed never becomes a
// wrong value of the right type.

export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;
}

export function listOfFields(value: unknown): Fields[] {
  return Array.isArray(value) ? value.flatMap<Fields>((entry) => fields(entry) ?? []) : [];
}

/** A text that is not empty. */
export function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function listOfText(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap<string>((entry) => text(entry) ?? []) : [];
}

export function flag(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** A whole number that is not negative. */
export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** An id as text. The data source writes some ids as text and some as numbers. */
export function idText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return text(value);
}
