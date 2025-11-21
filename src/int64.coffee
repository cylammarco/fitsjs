# New: src/int64.coffee
# Int64 helper for fitsjs
# - Uses native BigInt + DataView.getBigInt64/getBigUint64 when available
# - Falls back to assembling BigInt manually if BigInt exists but DataView lacks methods
# - Otherwise returns decimal string for reads, and best-effort Numbers for writes
#
# Exposes:
#  - readInt64FromView(viewOrBuffer, offset=0, littleEndian=false)
#  - readUint64FromView(...)
#  - writeInt64ToView(viewOrBuffer, offset, value, littleEndian=false)
#  - writeUint64ToView(...)
#  - toNumberIfSafe(value) -> Number or null
#  - toString(value) -> string

Int64 =

  HAS_BIGINT: (typeof BigInt) isnt 'undefined'

  _viewAndOffset: (bufferOrView, offset=0) ->
    if bufferOrView instanceof DataView
      [bufferOrView, offset]
    else if bufferOrView instanceof ArrayBuffer
      [new DataView(bufferOrView), offset]
    else if bufferOrView? and bufferOrView.buffer?
      [new DataView(bufferOrView.buffer, bufferOrView.byteOffset), offset]
    else
      throw new Error('Unsupported buffer type for Int64 helper')

  readInt64FromView: (bufferOrView, offset=0, littleEndian=false) ->
    [dv, off] = Int64._viewAndOffset(bufferOrView, offset)

    # Use native BigInt DataView API when available
    if Int64.HAS_BIGINT and typeof dv.getBigInt64 is 'function'
      return dv.getBigInt64(off, littleEndian)

    # If BigInt exists but DataView.getBigInt64 doesn't, manually combine
    if Int64.HAS_BIGINT
      if littleEndian
        low = BigInt(dv.getUint32(off, true))
        high = BigInt(dv.getInt32(off + 4, true))
      else
        high = BigInt(dv.getInt32(off, false))
        low = BigInt(dv.getUint32(off + 4, false))
      return (high << 32n) | low

    # No BigInt available: return decimal string with sign (best-effort)
    if littleEndian
      low32 = dv.getUint32(off, true)
      high32 = dv.getInt32(off + 4, true)
    else
      high32 = dv.getInt32(off, false)
      low32 = dv.getUint32(off + 4, false)

    # Combine into decimal (may lose precision if > 2^53)
    total = high32 * 4294967296 + low32
    # If negative (signed high32), compute negative two's complement representation
    if high32 < 0
      two64 = 18446744073709551616 # 2^64
      posVal = two64 - (high32 * -4294967296 + low32)  # approximate
      return "-" + String(posVal)
    return String(total)

  readUint64FromView: (bufferOrView, offset=0, littleEndian=false) ->
    [dv, off] = Int64._viewAndOffset(bufferOrView, offset)

    if Int64.HAS_BIGINT and typeof dv.getBigUint64 is 'function'
      return dv.getBigUint64(off, littleEndian)

    if Int64.HAS_BIGINT
      if littleEndian
        low = BigInt(dv.getUint32(off, true))
        high = BigInt(dv.getUint32(off + 4, true))
      else
        high = BigInt(dv.getUint32(off, false))
        low = BigInt(dv.getUint32(off + 4, false))
      return (high << 32n) | low

    if littleEndian
      low = dv.getUint32(off, true)
      high = dv.getUint32(off + 4, true)
    else
      high = dv.getUint32(off, false)
      low = dv.getUint32(off + 4, false)
    return String(high * 4294967296 + low)

  writeInt64ToView: (bufferOrView, offset, value, littleEndian=false) ->
    [dv, off] = Int64._viewAndOffset(bufferOrView, offset)

    # Accept BigInt, Number, or decimal string
    if Int64.HAS_BIGINT and typeof dv.setBigInt64 is 'function'
      val = if typeof value is 'string' then BigInt(value) else if typeof value is 'number' then BigInt(value) else value
      dv.setBigInt64(off, val, littleEndian)
      return

    if Int64.HAS_BIGINT
      val = if typeof value is 'string' then BigInt(value) else if typeof value is 'number' then BigInt(value) else value
      if littleEndian
        low = Number(val & 0xffffffffn)
        high = Number((val >> 32n) & 0xffffffffn)
        dv.setUint32(off, low, true)
        dv.setInt32(off + 4, high, true)
      else
        high = Number((val >> 32n) & 0xffffffffn)
        low = Number(val & 0xffffffffn)
        dv.setInt32(off, high, false)
        dv.setUint32(off + 4, low, false)
      return

    # No BigInt: best-effort via Number (may lose precision)
    num = if typeof value is 'string' then Number(value) else Number(value)
    if littleEndian
      dv.setUint32(off, num >>> 0, true)
      dv.setInt32(off + 4, (num / 4294967296) | 0, true)
    else
      dv.setInt32(off, (num / 4294967296) | 0, false)
      dv.setUint32(off + 4, num >>> 0, false)

  writeUint64ToView: (bufferOrView, offset, value, littleEndian=false) ->
    [dv, off] = Int64._viewAndOffset(bufferOrView, offset)

    if Int64.HAS_BIGINT and typeof dv.setBigUint64 is 'function'
      val = if typeof value is 'string' then BigInt(value) else if typeof value is 'number' then BigInt(value) else value
      dv.setBigUint64(off, val, littleEndian)
      return

    if Int64.HAS_BIGINT
      val = if typeof value is 'string' then BigInt(value) else if typeof value is 'number' then BigInt(value) else value
      if littleEndian
        dv.setUint32(off, Number(val & 0xffffffffn), true)
        dv.setUint32(off + 4, Number((val >> 32n) & 0xffffffffn), true)
      else
        dv.setUint32(off, Number((val >> 32n) & 0xffffffffn), false)
        dv.setUint32(off + 4, Number(val & 0xffffffffn), false)
      return

    num = if typeof value is 'string' then Number(value) else Number(value)
    if littleEndian
      dv.setUint32(off, num >>> 0, true)
      dv.setUint32(off + 4, (num / 4294967296) >>> 0, true)
    else
      dv.setUint32(off, (num / 4294967296) >>> 0, false)
      dv.setUint32(off + 4, num >>> 0, false)

  toNumberIfSafe: (val) ->
    if typeof val is 'bigint'
      max = BigInt(Number.MAX_SAFE_INTEGER)
      min = BigInt(Number.MIN_SAFE_INTEGER)
      if val <= max and val >= min
        return Number(val)
      return null
    if typeof val is 'string'
      n = Number(val)
      if isFinite(n) and Math.abs(n) <= Number.MAX_SAFE_INTEGER
        return n
      return null
    if typeof val is 'number'
      return val
    return null

  toString: (val) ->
    if typeof val is 'bigint'
      String(val)
    else
      String(val)

module.exports = Int64
