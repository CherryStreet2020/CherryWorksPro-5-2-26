/**
 * A case-key prefix no earlier run can hold. Prefixes are unique per org, and a
 * dev database keeps the clients of a run that died before its cleanup, so a
 * fixed prefix fails (as "ABC2-1") on every run after that. Letters only, and
 * short enough to be used whole when it is the first word of a client name.
 */
export function uniqueCasePrefix(): string {
  return Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
}
