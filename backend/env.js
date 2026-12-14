// A number from the environment, or `fallback` when the setting is unset, blank or not a number.
// `||` would silently discard an explicit 0 override (0 is falsy), so this doesn't use it.
export function envNumber(name, fallback) {
  if (process.env[name] === undefined || process.env[name] === '') return fallback;
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}
