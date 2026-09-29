import { FitsParseError, FitsRangeError, FitsUnsupportedError } from "./errors.js";

const asciiDecoder = new TextDecoder("ascii");
const TFORM_PATTERN = /^(\d*)\s*([PQ]?)([LXBIJKAEDCM])(?:\(\d+\))?$/i;
const ELEMENT_BYTE_LENGTH = Object.freeze({
  L: 1,
  B: 1,
  I: 2,
  J: 4,
  K: 8,
  A: 1,
  E: 4,
  D: 8,
  C: 8,
  M: 16
});
const INTEGER_TYPES = new Set(["B", "I", "J", "K"]);
const NUMERIC_TYPES = new Set(["B", "I", "J", "K", "E", "D"]);

function asSafeInteger(value, label, fallback) {
  const actual = value ?? fallback;
  if (typeof actual === "bigint") {
    if (actual > BigInt(Number.MAX_SAFE_INTEGER) || actual < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new FitsParseError(`${label} exceeds JavaScript's safe integer range.`);
    }
    return Number(actual);
  }

  if (!Number.isSafeInteger(actual)) {
    throw new FitsParseError(`${label} must be a safe integer.`);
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

function checkedMultiply(left, right, label) {
  if (left !== 0 && right > Math.floor(Number.MAX_SAFE_INTEGER / left)) {
    throw new FitsRangeError(`${label} exceeds JavaScript's safe integer range.`);
  }
  return left * right;
}

function checkedAdd(left, right, label) {
  if (left > Number.MAX_SAFE_INTEGER - right) {
    throw new FitsRangeError(`${label} exceeds JavaScript's safe integer range.`);
  }
  return left + right;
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

function parseTform(format) {
  const match = TFORM_PATTERN.exec(String(format).trim());
  if (!match) {
    throw new FitsUnsupportedError(`Unsupported binary-table TFORM value ${JSON.stringify(format)}.`);
  }

  const repeat = match[1] === "" ? 1 : Number(match[1]);
  if (!Number.isSafeInteger(repeat) || repeat < 1) {
    throw new FitsParseError(`TFORM repeat count ${match[1]} is invalid.`);
  }

  const descriptor = match[2].toUpperCase() || null;
  const type = match[3].toUpperCase();
  if (descriptor && type === "X") {
    throw new FitsUnsupportedError("Variable-length X columns are not supported.");
  }

  return { repeat, descriptor, type };
}

function valuesByteLength(type, count) {
  if (type === "X") {
    return Math.ceil(count / 8);
  }
  const elementByteLength = ELEMENT_BYTE_LENGTH[type];
  if (!elementByteLength) {
    throw new FitsUnsupportedError(`Unsupported binary-table element type ${type}.`);
  }
  return checkedMultiply(count, elementByteLength, "Binary-table value length");
}

function columnByteLength(format) {
  if (format.descriptor) {
    return checkedMultiply(format.repeat, format.descriptor === "P" ? 8 : 16, "Binary-table descriptor length");
  }
  return valuesByteLength(format.type, format.repeat);
}

function uniqueColumnName(header, index, usedNames) {
  const provided = header.get(`TTYPE${index}`, "");
  const baseName = typeof provided === "string" && provided.trim() ? provided.trim() : `COL${index}`;
  let name = baseName;
  let suffix = 2;
  while (usedNames.has(name)) {
    name = `${baseName}_${suffix}`;
    suffix += 1;
  }
  usedNames.add(name);
  return name;
}

function parseDimensions(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = /^\s*\((.*)\)\s*$/.exec(value);
  if (!match) {
    return null;
  }
  const dimensions = match[1].split(",").map((entry) => Number(entry.trim()));
  return dimensions.every((entry) => Number.isSafeInteger(entry) && entry >= 0) ? dimensions : null;
}

function valuesEqual(left, right) {
  if (right === null || right === undefined) {
    return false;
  }
  try {
    if (typeof left === "bigint") {
      return left === (typeof right === "bigint" ? right : BigInt(right));
    }
    return left === Number(right);
  } catch {
    return false;
  }
}

function unsignedOffset(type) {
  if (type === "I") {
    return 2 ** 15;
  }
  if (type === "J") {
    return 2 ** 31;
  }
  if (type === "K") {
    return 1n << 63n;
  }
  return null;
}

function readRawScalar(view, type, offset) {
  switch (type) {
    case "L":
      return view.getUint8(offset) === 84;
    case "B":
      return view.getUint8(offset);
    case "I":
      return view.getInt16(offset, false);
    case "J":
      return view.getInt32(offset, false);
    case "K":
      return view.getBigInt64(offset, false);
    case "E":
      return view.getFloat32(offset, false);
    case "D":
      return view.getFloat64(offset, false);
    case "C":
      return { real: view.getFloat32(offset, false), imaginary: view.getFloat32(offset + 4, false) };
    case "M":
      return { real: view.getFloat64(offset, false), imaginary: view.getFloat64(offset + 8, false) };
    default:
      throw new FitsUnsupportedError(`Unsupported binary-table scalar type ${type}.`);
  }
}

function scalarByteLength(type) {
  return ELEMENT_BYTE_LENGTH[type];
}

function applyNumericTransform(raw, column) {
  if (INTEGER_TYPES.has(column.type) && valuesEqual(raw, column.nullValue)) {
    return null;
  }

  if (isOne(column.scale) && column.type !== "B" && column.zero === unsignedOffset(column.type)) {
    return typeof raw === "bigint" ? raw + column.zero : raw + column.zero;
  }

  if (isOne(column.scale) && isZero(column.zero)) {
    return raw;
  }

  return Number(raw) * toFiniteNumber(column.scale, `TSCAL${column.index}`) + toFiniteNumber(column.zero, `TZERO${column.index}`);
}

function decodeScalar(view, type, offset, column) {
  const raw = readRawScalar(view, type, offset);
  if (NUMERIC_TYPES.has(type)) {
    return applyNumericTransform(raw, column);
  }
  if (type === "C" || type === "M") {
    return {
      real: Number(raw.real) * toFiniteNumber(column.scale, `TSCAL${column.index}`) + toFiniteNumber(column.zero, `TZERO${column.index}`),
      imaginary: Number(raw.imaginary) * toFiniteNumber(column.scale, `TSCAL${column.index}`) + toFiniteNumber(column.zero, `TZERO${column.index}`)
    };
  }
  return raw;
}

function decodeText(view, offset, count) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, count);
  return asciiDecoder.decode(bytes).replace(/\s+$/, "");
}

function decodeBits(view, offset, count) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, Math.ceil(count / 8));
  const bits = [];
  for (let index = 0; index < count; index += 1) {
    bits.push(Boolean(bytes[Math.floor(index / 8)] & (1 << (7 - (index % 8)))));
  }
  return bits;
}

function decodeValues(view, offset, column, count) {
  if (column.type === "A") {
    return decodeText(view, offset, count);
  }
  if (column.type === "X") {
    return decodeBits(view, offset, count);
  }

  const values = [];
  const byteLength = scalarByteLength(column.type);
  for (let index = 0; index < count; index += 1) {
    values.push(decodeScalar(view, column.type, offset + index * byteLength, column));
  }
  return count === 1 ? values[0] : values;
}

function descriptorInteger(value, label) {
  if (typeof value === "bigint") {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < 0n) {
      throw new FitsRangeError(`${label} is outside JavaScript's supported range.`);
    }
    return Number(value);
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new FitsRangeError(`${label} must be a non-negative safe integer.`);
  }
  return value;
}

export class BinaryTableData {
  constructor(hdu) {
    this.hdu = hdu;
    this.header = hdu.header;
    this.rowByteLength = nonNegativeInteger(this.header, "NAXIS1");
    this.rowCount = nonNegativeInteger(this.header, "NAXIS2");
    this.mainDataByteLength = checkedMultiply(this.rowByteLength, this.rowCount, "Binary-table data length");
    this.heapOffset = nonNegativeInteger(this.header, "THEAP", this.mainDataByteLength);
    this.columns = this.buildColumns();

    if (this.heapOffset > this.hdu.dataLength || this.mainDataByteLength > this.hdu.dataLength) {
      throw new FitsParseError("Binary-table rows or heap extend beyond the HDU data area.");
    }
  }

  buildColumns() {
    const fieldCount = nonNegativeInteger(this.header, "TFIELDS");
    const columns = [];
    const usedNames = new Set();
    let offset = 0;

    for (let index = 1; index <= fieldCount; index += 1) {
      const format = parseTform(this.header.get(`TFORM${index}`));
      const byteLength = columnByteLength(format);
      const column = {
        index,
        name: uniqueColumnName(this.header, index, usedNames),
        format: this.header.get(`TFORM${index}`),
        type: format.type,
        repeat: format.repeat,
        descriptor: format.descriptor,
        offset,
        byteLength,
        scale: this.header.get(`TSCAL${index}`, 1),
        zero: this.header.get(`TZERO${index}`, 0),
        nullValue: this.header.get(`TNULL${index}`, null),
        unit: this.header.get(`TUNIT${index}`, null),
        dimensions: parseDimensions(this.header.get(`TDIM${index}`, null))
      };
      offset = checkedAdd(offset, byteLength, "Binary-table row length");
      columns.push(Object.freeze(column));
    }

    if (offset > this.rowByteLength) {
      throw new FitsParseError(`TFORM columns require ${offset} bytes but NAXIS1 is ${this.rowByteLength}.`);
    }

    return Object.freeze(columns);
  }

  async read(options = {}) {
    return this.readRows(options);
  }

  async readRow(index, options = {}) {
    const rows = await this.readRows({ ...options, start: index, count: 1 });
    return rows[0];
  }

  async readRows({ start = 0, count = this.rowCount - start, columns = null } = {}) {
    if (!Number.isSafeInteger(start) || start < 0 || start > this.rowCount) {
      throw new RangeError(`Row start ${start} is outside this table.`);
    }
    if (!Number.isSafeInteger(count) || count < 0 || count > this.rowCount - start) {
      throw new RangeError(`Row count ${count} is outside this table.`);
    }

    const selectedColumns = this.resolveColumns(columns);
    const byteLength = checkedMultiply(count, this.rowByteLength, "Requested table data length");
    const buffer = await this.hdu.source.read(this.hdu.dataOffset + start * this.rowByteLength, byteLength);
    const view = new DataView(buffer);
    const rows = [];

    for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
      const row = Object.create(null);
      const rowOffset = rowIndex * this.rowByteLength;
      for (const column of selectedColumns) {
        row[column.name] = column.descriptor
          ? await this.decodeVariableColumn(view, rowOffset + column.offset, column)
          : decodeValues(view, rowOffset + column.offset, column, column.repeat);
      }
      rows.push(row);
    }

    return rows;
  }

  async readColumn(name, options = {}) {
    const column = this.resolveColumns([name])[0];
    const rows = await this.readRows({ ...options, columns: [column.name] });
    return rows.map((row) => row[column.name]);
  }

  resolveColumns(columns) {
    if (columns === null || columns === undefined) {
      return this.columns;
    }

    return columns.map((reference) => {
      const column = typeof reference === "number"
        ? this.columns[reference]
        : this.columns.find((entry) => entry.name === reference);
      if (!column) {
        throw new RangeError(`Unknown binary-table column ${String(reference)}.`);
      }
      return column;
    });
  }

  async decodeVariableColumn(view, offset, column) {
    const descriptorByteLength = column.descriptor === "P" ? 8 : 16;
    const values = [];

    for (let descriptorIndex = 0; descriptorIndex < column.repeat; descriptorIndex += 1) {
      const descriptorOffset = offset + descriptorIndex * descriptorByteLength;
      const count = descriptorInteger(
        column.descriptor === "P" ? view.getInt32(descriptorOffset, false) : view.getBigInt64(descriptorOffset, false),
        "Variable-length array size"
      );
      const heapOffset = descriptorInteger(
        column.descriptor === "P" ? view.getInt32(descriptorOffset + 4, false) : view.getBigInt64(descriptorOffset + 8, false),
        "Variable-length array offset"
      );
      values.push(await this.readHeapValues(column, count, heapOffset));
    }

    return column.repeat === 1 ? values[0] : values;
  }

  async readHeapValues(column, count, relativeOffset) {
    const byteLength = valuesByteLength(column.type, count);
    const heapStart = checkedAdd(this.heapOffset, relativeOffset, "Heap offset");
    if (heapStart > this.hdu.dataLength || byteLength > this.hdu.dataLength - heapStart) {
      throw new FitsRangeError(`Variable-length column ${column.name} points outside the FITS heap.`);
    }

    const buffer = await this.hdu.source.read(this.hdu.dataOffset + heapStart, byteLength);
    return decodeValues(new DataView(buffer), 0, column, count);
  }
}