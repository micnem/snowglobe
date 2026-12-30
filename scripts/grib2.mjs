// Minimal GRIB2 decoder: one message, regular lat/lon grid, packing templates 5.0, 5.2 and 5.3.
const s16 = (b, o) => { const v = b.readUInt16BE(o); return v & 0x8000 ? -(v & 0x7fff) : v }
const signed = (b, o, n) => { let v = b[o] & 0x7f; for (let i = 1; i < n; i++) v = v * 256 + b[o + i]; return b[o] & 0x80 ? -v : v }

class Bits {
  constructor(buf, byte = 0) { this.b = buf; this.p = byte * 8 }
  read(n) {
    let v = 0
    while (n > 0) {
      const free = 8 - (this.p & 7), take = Math.min(free, n)
      v = v * (1 << take) + ((this.b[this.p >> 3] >> (free - take)) & ((1 << take) - 1))
      this.p += take; n -= take
    }
    return v
  }
  align() { this.p = (this.p + 7) & ~7 }
}

export function decodeGrib2(buf) {
  if (buf.toString('latin1', 0, 4) !== 'GRIB' || buf[7] !== 2) throw new Error('not a GRIB2 message')
  const sec = {}
  for (let o = 16; buf.toString('latin1', o, o + 4) !== '7777';) {
    const len = buf.readUInt32BE(o)
    sec[buf[o + 4]] = buf.subarray(o, o + len)
    o += len
  }
  const g = sec[3], r = sec[5], bm = sec[6], d = sec[7]
  if (g.readUInt16BE(12) !== 0) throw new Error('unsupported grid')
  const nx = g.readUInt32BE(30), ny = g.readUInt32BE(34), total = nx * ny
  const n = r.readUInt32BE(5), tpl = r.readUInt16BE(9)
  const R = r.readFloatBE(11), E = 2 ** s16(r, 15), D = 10 ** -s16(r, 17), bits = r[19]
  let vals
  if (tpl === 0) {
    vals = new Float64Array(n)
    if (bits) { const br = new Bits(d, 5); for (let i = 0; i < n; i++) vals[i] = br.read(bits) }
  } else if (tpl === 2 || tpl === 3) vals = complex(r, d, n, bits, tpl === 3)
  else throw new Error(`unsupported packing template 5.${tpl}`)

  const out = new Float32Array(total).fill(NaN)
  const hasMap = bm[5] === 0
  if (!hasMap && bm[5] !== 255) throw new Error('unsupported bitmap')
  for (let i = 0, k = 0; i < total; i++) {
    if (hasMap && !(bm[6 + (i >> 3)] & (0x80 >> (i & 7)))) continue
    out[i] = (R + vals[k++] * E) * D
  }
  return { nx, ny, values: out }
}

function complex(r, d, n, bits, spatial) {
  const missing = r[22]
  const ng = r.readUInt32BE(31), refW = r[35], wBits = r[36]
  const refL = r.readUInt32BE(37), lInc = r[41], lastL = r.readUInt32BE(42), lBits = r[46]
  const order = spatial ? r[47] : 0, nOct = spatial ? r[48] : 0
  let o = 5
  const first = []
  let min = 0
  if (spatial && nOct) {
    for (let i = 0; i < order; i++, o += nOct) first.push(signed(d, o, nOct))
    min = signed(d, o, nOct); o += nOct
  }
  const br = new Bits(d, o)
  const refs = Array.from({ length: ng }, () => br.read(bits)); br.align()
  const widths = Array.from({ length: ng }, () => refW + br.read(wBits)); br.align()
  const lens = Array.from({ length: ng }, () => refL + lInc * br.read(lBits)); br.align()
  lens[ng - 1] = lastL
  const v = new Float64Array(n)
  let k = 0
  for (let i = 0; i < ng; i++) {
    const w = widths[i], top = 2 ** w - 1, refTop = 2 ** bits - 1
    for (let j = 0; j < lens[i]; j++) {
      const x = w ? br.read(w) : 0
      const gone = missing && (w ? x === top || (missing === 2 && x === top - 1) : refs[i] === refTop || (missing === 2 && refs[i] === refTop - 1))
      v[k++] = gone ? NaN : refs[i] + x
    }
  }
  if (k !== n) throw new Error(`group lengths give ${k} values, expected ${n}`)
  if (order) {
    let a = 0, b = 0, seen = 0 // b = previous value, a = the one before it
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(v[i])) continue
      if (seen < order) v[i] = first[seen]
      else v[i] += min + (order === 1 ? b : 2 * b - a)
      a = b; b = v[i]; seen++
    }
  }
  return v
}
