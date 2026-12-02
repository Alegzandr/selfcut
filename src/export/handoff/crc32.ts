/**
 * CRC-32 (the ZIP polynomial), sliced by eight.
 *
 * In its own module, with nothing imported, because it runs in two places: on
 * the page for the small entries of an archive, and in `crcWorker` for the
 * rushes, which can be gigabytes.
 *
 * The textbook loop looks one byte up per step, and every step waits on the
 * one before it. Slicing-by-8 folds eight bytes per step through eight tables
 * whose lookups do not depend on each other, which is several times the
 * throughput for 8 KB of tables. The result is the same number, bit for bit.
 */

/** Eight 256-entry tables, back to back: table `k` starts at `k * 256`. */
const TABLES = (() => {
  const tables = new Uint32Array(8 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tables[n] = c >>> 0;
  }
  // Table k is table k-1 advanced by one more zero byte.
  for (let k = 1; k < 8; k++) {
    for (let n = 0; n < 256; n++) {
      const prev = tables[(k - 1) * 256 + n]!;
      tables[k * 256 + n] = (tables[prev & 0xff]! ^ (prev >>> 8)) >>> 0;
    }
  }
  return tables;
})();

/** CRC-32 (the ZIP polynomial), continued from `crc` over `bytes`. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  const t = TABLES;
  let c = ~crc >>> 0;
  let i = 0;
  const end8 = bytes.length - (bytes.length % 8);
  for (; i < end8; i += 8) {
    c ^= bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24);
    c =
      t[1792 + (c & 0xff)]! ^
      t[1536 + ((c >>> 8) & 0xff)]! ^
      t[1280 + ((c >>> 16) & 0xff)]! ^
      t[1024 + (c >>> 24)]! ^
      t[768 + bytes[i + 4]!]! ^
      t[512 + bytes[i + 5]!]! ^
      t[256 + bytes[i + 6]!]! ^
      t[bytes[i + 7]!]!;
  }
  for (; i < bytes.length; i++) c = t[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}
