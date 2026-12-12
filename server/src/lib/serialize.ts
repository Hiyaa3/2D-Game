/** BigInts can't go into JSON directly, so they are sent as strings. */
export function bigintToString<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v)));
}
