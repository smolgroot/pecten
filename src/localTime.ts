/** The device's local date and time, counted as if it were UTC, for `set_local_time`. */
export function localTimeSeconds(now = new Date()) {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()) / 1000
}
