/**
 * Minimal CBOR decoder (RFC 8949) for WebAuthn: unsigned/negative integers, byte and text strings,
 * arrays, maps, simple values (false/true/null/undefined). Rejects indefinite lengths, tags, floats
 * and anything else WebAuthn data doesn't use. Returns the value and the number of bytes read.
 */
export type CborValue = number | bigint | Uint8Array | string | boolean | null | undefined | CborValue[] | Map<CborValue, CborValue>;

const MAX_DEPTH = 16;
const MAX_ITEMS = 1024;

export function decodeCbor(buf: Uint8Array, offset = 0): { value: CborValue; end: number } {
  let p = offset;
  const need = (n: number) => {
    if (p + n > buf.length) throw new Error("CBOR: truncated input");
  };
  const readLen = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) { need(1); return buf[p++]; }
    if (info === 25) { need(2); const v = (buf[p] << 8) | buf[p + 1]; p += 2; return v; }
    if (info === 26) { need(4); const v = ((buf[p] << 24) >>> 0) + (buf[p + 1] << 16) + (buf[p + 2] << 8) + buf[p + 3]; p += 4; return v; }
    if (info === 27) {
      need(8);
      const hi = ((buf[p] << 24) >>> 0) + (buf[p + 1] << 16) + (buf[p + 2] << 8) + buf[p + 3];
      const lo = ((buf[p + 4] << 24) >>> 0) + (buf[p + 5] << 16) + (buf[p + 6] << 8) + buf[p + 7];
      p += 8;
      const v = hi * 2 ** 32 + lo;
      if (!Number.isSafeInteger(v)) throw new Error("CBOR: integer too large");
      return v;
    }
    throw new Error("CBOR: unsupported length encoding");
  };
  const item = (depth: number): CborValue => {
    if (depth > MAX_DEPTH) throw new Error("CBOR: nesting too deep");
    need(1);
    const b = buf[p++];
    const major = b >> 5;
    const info = b & 31;
    switch (major) {
      case 0: return readLen(info);
      case 1: return -1 - readLen(info);
      case 2: { const n = readLen(info); need(n); const v = buf.slice(p, p + n); p += n; return v; }
      case 3: { const n = readLen(info); need(n); const v = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(p, p + n)); p += n; return v; }
      case 4: {
        const n = readLen(info);
        if (n > MAX_ITEMS) throw new Error("CBOR: array too long");
        const out: CborValue[] = [];
        for (let i = 0; i < n; i++) out.push(item(depth + 1));
        return out;
      }
      case 5: {
        const n = readLen(info);
        if (n > MAX_ITEMS) throw new Error("CBOR: map too large");
        const m = new Map<CborValue, CborValue>();
        for (let i = 0; i < n; i++) {
          const k = item(depth + 1);
          if (typeof k !== "number" && typeof k !== "string") throw new Error("CBOR: unsupported map key");
          if (m.has(k)) throw new Error("CBOR: duplicate map key");
          m.set(k, item(depth + 1));
        }
        return m;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info === 23) return undefined;
        throw new Error("CBOR: unsupported simple/float value");
      default:
        throw new Error("CBOR: unsupported major type");
    }
  };
  const value = item(0);
  return { value, end: p };
}

/** Tiny encoder used only by tests (maps with int/string keys, ints, bytes, strings). */
export function encodeCbor(v: CborValue): Uint8Array {
  const out: number[] = [];
  const head = (major: number, n: number) => {
    if (n < 24) out.push((major << 5) | n);
    else if (n < 256) out.push((major << 5) | 24, n);
    else if (n < 65536) out.push((major << 5) | 25, n >> 8, n & 255);
    else out.push((major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
  };
  const enc = (x: CborValue) => {
    if (typeof x === "number") x >= 0 ? head(0, x) : head(1, -1 - x);
    else if (x instanceof Uint8Array) { head(2, x.length); out.push(...x); }
    else if (typeof x === "string") { const b = new TextEncoder().encode(x); head(3, b.length); out.push(...b); }
    else if (Array.isArray(x)) { head(4, x.length); x.forEach(enc); }
    else if (x instanceof Map) { head(5, x.size); for (const [k, val] of x) { enc(k); enc(val); } }
    else if (x === false) out.push(0xf4);
    else if (x === true) out.push(0xf5);
    else if (x === null) out.push(0xf6);
    else throw new Error("encodeCbor: unsupported");
  };
  enc(v);
  return Uint8Array.from(out);
}
