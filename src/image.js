import { FitsParseError, FitsUnsupportedError } from "./errors.js";

const INTEGER_BITPIX = new Set([8, 16, 32, 64]);
const FLOAT_BITPIX = new Set([-32, -64]);

function asSafeInteger(value, keyword, fallback) {
  const actual = value ?? fallback;
  if (typeof actual === "bigint") {
    if (actual > BigInt(Number.MAX_SAFE_INTEGER) || actual < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new FitsParseError(`${keyword} exceeds JavaScript's safe integer range.`);
    }
    return Number(actual);
  }

  if (!Number.isSafeInteger(actual)) {
    throw new FitsParseError(`${keyword} must be a safe integer.`);
  }

  return actual;
}

function nonNegativeInteger(header, keyword, fallback = 0) {
  const value = asSafeInteger(header.get(keyword), keyword, fallback);
  if (value < 0) {
    throw new FitsParseError(`${keyword} must not be negative.`);
  }
  return value;
}

function checkedMultiply(left, right) {
  if (left !== 0 && right > Math.floor(Number.MAX_SAFE_INTEGER / left)) {
    throw new FitsParseError("Image dimensions exceed JavaScript's safe integer range.");
  }
  return left * right;
}

function isOne(value) {
  return value === 1 || value === 1n;
}

function isZero(value) {
  return value === 0 || value === 0n;
}

function toFiniteNumber(value, keyword) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new FitsParseError(`${keyword} must be finite.`);
  }
  return number;
}

function unsignedOffset(bitpix) {
  if (bitpix === 64) {
    return 1n << 63n;
  }
  return 2 ** (bitpix - 1);
}

function hasUnsignedOffset(bitpix, bzero) {
  return bzero === unsignedOffset(bitpix);
}

function integerReader(view, bitpix, byteOffset) {
  switch (bitpix) {
    case 8:
      return view.getUint8(byteOffset);
    case 16:
      return view.getInt16(byteOffset, false);
    case 32:
      return view.getInt32(byteOffset, false);
    case 64:
      return view.getBigInt64(byteOffset, false);
    default:
      throw new FitsUnsupportedError(`Unsupported integer BITPIX value ${bitpix}.`);
  }
}

function floatReader(view, bitpix, byteOffset) {
  if (bitpix === -32) {
    return view.getFloat32(byteOffset, false);
  }
  if (bitpix === -64) {
    return view.getFloat64(byteOffset, false);
  }
  throw new FitsUnsupportedError(`Unsupported floating-point BITPIX value ${bitpix}.`);
}

function rawIntegerArray(bitpix, values) {
  switch (bitpix) {
    case 8:
      return new Uint8Array(values);
    case 16:
      return new Int16Array(values);
    case 32:
      return new Int32Array(values);
    case 64:
      return new BigInt64Array(values);
    default:
      throw new FitsUnsupportedError(`Unsupported integer BITPIX value ${bitpix}.`);
  }
}

function unsignedIntegerArray(bitpix, values) {
  switch (bitpix) {
    case 8:
      return new Uint8Array(values);
    case 16:
      return new Uint16Array(values);
    case 32:
      return new Uint32Array(values);
    case 64:
      return new BigUint64Array(values);
    default:
      throw new FitsUnsupportedError(`Unsupported integer BITPIX value ${bitpix}.`);
  }
}

function validateIntegerMode(integerMode) {
  if (integerMode !== "bigint" && integerMode !== "number") {
    throw new TypeError('integerMode must be either "bigint" or "number".');
  }
}

export class ImageData {
  constructor(hdu) {
    this.hdu = hdu;
    this.header = hdu.header;
    this.bitpix = asSafeInteger(this.header.get("BITPIX"), "BITPIX");

    if (!INTEGER_BITPIX.has(this.bitpix) && !FLOAT_BITPIX.has(this.bitpix)) {
      throw new FitsUnsupportedError(`BITPIX ${this.bitpix} is not supported.`);
    }

    const axisCount = nonNegativeInteger(this.header, "NAXIS");
    this.dimensions = [];
    for (let axis = 1; axis <= axisCount; axis += 1) {
      this.dimensions.push(nonNegativeInteger(this.header, `NAXIS${axis}`));
    }

    this.width = this.dimensions[0] ?? 0;
    this.height = this.dimensions[1] ?? 1;
    this.valuesPerFrame = checkedMultiply(this.width, this.height);
    this.frameCount = this.dimensions.slice(2).reduce(checkedMultiply, 1);
    this.bytesPerValue = Math.abs(this.bitpix) / 8;
    this.frameByteLength = checkedMultiply(this.valuesPerFrame, this.bytesPerValue);
  }

  async read(options = {}) {
    return this.readImage(options);
  }

  async readImage({ frame = 0, applyScaling = true, integerMode = "bigint" } = {}) {
    validateIntegerMode(integerMode);
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= this.frameCount) {
      throw new RangeError(`Frame ${frame} is outside the image cube.`);
    }

    const pcount = nonNegativeInteger(this.header, "PCOUNT");
    const gcount = nonNegativeInteger(this.header, "GCOUNT", 1);
    if (pcount !== 0 || gcount !== 1) {
      throw new FitsUnsupportedError("Random-groups images are not supported.");
    }

    const buffer = await this.hdu.source.read(
      this.hdu.dataOffset + frame * this.frameByteLength,
      this.frameByteLength
    );
    const view = new DataView(buffer);
    const bscale = this.header.get("BSCALE", 1);
    const bzero = this.header.get("BZERO", 0);
    const blank = this.header.get("BLANK", null);

    if (INTEGER_BITPIX.has(this.bitpix)) {
      return this.decodeInteger(view, { applyScaling, integerMode, bscale, bzero, blank });
    }
    return this.decodeFloat(view, { applyScaling, bscale, bzero });
  }

  async *frames(options = {}) {
    for (let frame = 0; frame < this.frameCount; frame += 1) {
      yield this.readImage({ ...options, frame });
    }
  }

  decodeInteger(view, { applyScaling, integerMode, bscale, bzero, blank }) {
    const identityScale = isOne(bscale) && isZero(bzero);
    const useUnsignedType = applyScaling && this.bitpix !== 8 && isOne(bscale) && hasUnsignedOffset(this.bitpix, bzero);
    const requiresFloatingOutput = (applyScaling && !identityScale && !useUnsignedType) || (applyScaling && blank !== null) || (this.bitpix === 64 && integerMode === "number");
    const values = this.valuesPerFrame;

    if (requiresFloatingOutput) {
      const output = new Float64Array(values);
      const scale = applyScaling ? toFiniteNumber(bscale, "BSCALE") : 1;
      const zero = applyScaling ? toFiniteNumber(bzero, "BZERO") : 0;
      const blankValue = blank === null ? null : typeof blank === "bigint" ? blank : BigInt(blank);

      for (let index = 0; index < values; index += 1) {
        const raw = integerReader(view, this.bitpix, index * this.bytesPerValue);
        if (blankValue !== null && (typeof raw === "bigint" ? raw : BigInt(raw)) === blankValue) {
          output[index] = Number.NaN;
        } else {
          output[index] = Number(raw) * scale + zero;
        }
      }
      return output;
    }

    if (useUnsignedType) {
      const output = unsignedIntegerArray(this.bitpix, values);
      const offset = unsignedOffset(this.bitpix);
      for (let index = 0; index < values; index += 1) {
        const raw = integerReader(view, this.bitpix, index * this.bytesPerValue);
        output[index] = typeof raw === "bigint" ? raw + offset : raw + offset;
      }
      return output;
    }

    const output = rawIntegerArray(this.bitpix, values);
    for (let index = 0; index < values; index += 1) {
      output[index] = integerReader(view, this.bitpix, index * this.bytesPerValue);
    }
    return output;
  }

  decodeFloat(view, { applyScaling, bscale, bzero }) {
    const identityScale = isOne(bscale) && isZero(bzero);
    const values = this.valuesPerFrame;
    const requiresFloat64 = this.bitpix === -64 || (applyScaling && !identityScale);
    const output = requiresFloat64 ? new Float64Array(values) : new Float32Array(values);
    const scale = applyScaling ? toFiniteNumber(bscale, "BSCALE") : 1;
    const zero = applyScaling ? toFiniteNumber(bzero, "BZERO") : 0;

    for (let index = 0; index < values; index += 1) {
      output[index] = floatReader(view, this.bitpix, index * this.bytesPerValue) * scale + zero;
    }
    return output;
  }
}