/**
 * Fields the user has changed since `baseline` (the last values the server
 * gave us). Used when a record refreshes under an open edit form: these keep
 * what was typed, every other field takes the fresh value.
 */
export function editedFields<T extends Record<string, unknown>>(baseline: T, current: T): (keyof T)[] {
  return (Object.keys(baseline) as (keyof T)[]).filter((k) => current[k] !== baseline[k]);
}
