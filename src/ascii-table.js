import { FitsParseError } from "./errors.js";

const asciiDecoder = new TextDecoder("ascii");
const TFORM_PATTERN = /^([AIFED])(\d+)(?:\.(\d+))?$/i;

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
    throw new FitsParseError(`${label} exceeds JavaScript's safe integer range.`);
  }
  return left * right;
}

function parseFormat(format) {
  const match = TFORM_PATTERN.exec(String(format).trim());
  if (!match) {
    throw new FitsParseError(`Invalid ASCII-table TFORM value ${JSON.stringify(format)}.`);
  }
  return { type: match[1].toUpperCase(), width: Number(match[2]) };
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

function parsedInteger(text) {
  const value = BigInt(text);
  if (value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)) {
    return Number(value);
  }
  return value;
}

function transformValue(value, column) {
  if (column.type === "A" || (column.scale === 1 && column.zero === 0)) {
    return value;
  }
  return Number(value) * column.scale + column.zero;
}

export class AsciiTableData {
  constructor(hdu) {
    this.hdu = hdu;
    this.header = hdu.header;
    this.rowByteLength = nonNegativeInteger(this.header, "NAXIS1");
    this.rowCount = nonNegativeInteger(this.header, "NAXIS2");
    this.columns = this.buildColumns();
  }

  buildColumns() {
    const fieldCount = nonNegativeInteger(this.header, "TFIELDS");
    const usedNames = new Set();
    const columns = [];
    let nextOffset = 0;

    for (let index = 1; index <= fieldCount; index += 1) {
      const format = parseFormat(this.header.get(`TFORM${index}`));
      const providedStart = this.header.get(`TBCOL${index}`, null);
      const offset = providedStart === null ? nextOffset : asSafeInteger(providedStart, `TBCOL${index}`) - 1;
      if (offset < 0 || offset + format.width > this.rowByteLength) {
        throw new FitsParseError(`ASCII-table column ${index} lies outside NAXIS1.`);
      }
      nextOffset = offset + format.width;

      const scale = this.header.get(`TSCAL${index}`, 1);
      const zero = this.header.get(`TZERO${index}`, 0);
      if (!Number.isFinite(Number(scale)) || !Number.isFinite(Number(zero))) {
        throw new FitsParseError(`TSCAL${index} and TZERO${index} must be finite.`);
      }

      columns.push(Object.freeze({
        index,
        name: uniqueColumnName(this.header, index, usedNames),
        type: format.type,
        width: format.width,
        offset,
        scale: Number(scale),
        zero: Number(zero),
        nullValue: this.header.get(`TNULL${index}`, null),
        unit: this.header.get(`TUNIT${index}`, null)
      }));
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
    const byteLength = checkedMultiply(count, this.rowByteLength, "Requested ASCII-table data length");
    const buffer = await this.hdu.source.read(this.hdu.dataOffset + start * this.rowByteLength, byteLength);
    const view = new Uint8Array(buffer);
    const rows = [];

    for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
      const row = Object.create(null);
      const rowOffset = rowIndex * this.rowByteLength;
      for (const column of selectedColumns) {
        row[column.name] = this.decodeValue(view, rowOffset + column.offset, column);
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
        throw new RangeError(`Unknown ASCII-table column ${String(reference)}.`);
      }
      return column;
    });
  }

  decodeValue(bytes, offset, column) {
    const text = asciiDecoder.decode(bytes.subarray(offset, offset + column.width));
    const trimmed = text.trim();
    if (column.nullValue !== null && trimmed === String(column.nullValue).trim()) {
      return null;
    }
    if (column.type === "A") {
      return trimmed;
    }
    if (trimmed === "") {
      return null;
    }
    if (column.type === "I") {
      return transformValue(parsedInteger(trimmed), column);
    }
    const value = Number(trimmed.replace(/[Dd]/g, "E"));
    if (!Number.isFinite(value)) {
      throw new FitsParseError(`Invalid ${column.type} value ${JSON.stringify(trimmed)} in column ${column.name}.`);
    }
    return transformValue(value, column);
  }
}