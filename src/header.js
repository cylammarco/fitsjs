import { FitsParseError } from "./errors.js";

const INTEGER_PATTERN = /^[+-]?\d+$/;
const FLOAT_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[DEde][+-]?\d+)?$/;

function normaliseKeyword(keyword) {
  return String(keyword).trim().toUpperCase();
}

function splitValueAndComment(field) {
  let inString = false;

  for (let index = 0; index < field.length; index += 1) {
    if (field[index] === "'") {
      if (inString && field[index + 1] === "'") {
        index += 1;
      } else {
        inString = !inString;
      }
    } else if (field[index] === "/" && !inString) {
      return [field.slice(0, index).trimEnd(), field.slice(index + 1).trim()];
    }
  }

  return [field.trimEnd(), null];
}

function parseStringValue(text) {
  let value = "";

  for (let index = 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === "'") {
      if (text[index + 1] === "'") {
        value += "'";
        index += 1;
      } else {
        break;
      }
    } else {
      value += character;
    }
  }

  return value;
}

export function parseFitsValue(valueText) {
  const value = valueText.trim();
  if (value === "") {
    return null;
  }

  if (value.startsWith("'")) {
    return parseStringValue(value);
  }

  if (value === "T") {
    return true;
  }

  if (value === "F") {
    return false;
  }

  if (INTEGER_PATTERN.test(value)) {
    const parsed = BigInt(value);
    if (parsed <= BigInt(Number.MAX_SAFE_INTEGER) && parsed >= BigInt(Number.MIN_SAFE_INTEGER)) {
      return Number(parsed);
    }
    return parsed;
  }

  if (FLOAT_PATTERN.test(value)) {
    return Number(value.replace(/[Dd]/g, "E"));
  }

  return value;
}

export function parseCard(raw) {
  if (typeof raw !== "string" || raw.length !== 80) {
    throw new FitsParseError("A FITS header card must contain exactly 80 characters.");
  }

  const basicKeyword = raw.slice(0, 8).trim();
  if (basicKeyword === "END" && raw.slice(8).trim() === "") {
    return { keyword: "END", value: null, comment: null, raw, isEnd: true };
  }

  let keyword = basicKeyword;
  let equalsIndex = raw.slice(8, 10) === "= " ? 8 : -1;

  if (basicKeyword === "HIERARCH") {
    equalsIndex = raw.indexOf("=");
    if (equalsIndex >= 0) {
      keyword = raw.slice(0, equalsIndex).trim();
    }
  }

  if (equalsIndex >= 0) {
    const fieldStart = equalsIndex === 8 ? 10 : equalsIndex + 1;
    const [valueText, comment] = splitValueAndComment(raw.slice(fieldStart));
    return {
      keyword,
      value: parseFitsValue(valueText),
      comment,
      raw,
      isEnd: false
    };
  }

  return {
    keyword,
    value: raw.slice(8).trimEnd(),
    comment: null,
    raw,
    isEnd: false
  };
}

export class FitsHeader {
  constructor(cards) {
    this.cards = Object.freeze([...cards]);
    this.byKeyword = new Map();

    for (const card of this.cards) {
      if (!card.keyword || card.isEnd) {
        continue;
      }

      const key = normaliseKeyword(card.keyword);
      const matchingCards = this.byKeyword.get(key) ?? [];
      matchingCards.push(card);
      this.byKeyword.set(key, matchingCards);
    }
  }

  get(keyword, fallback = null) {
    const cards = this.byKeyword.get(normaliseKeyword(keyword));
    return cards?.at(-1)?.value ?? fallback;
  }

  getCard(keyword) {
    return this.byKeyword.get(normaliseKeyword(keyword))?.at(-1) ?? null;
  }

  getAll(keyword) {
    return [...(this.byKeyword.get(normaliseKeyword(keyword)) ?? [])];
  }

  has(keyword) {
    return this.byKeyword.has(normaliseKeyword(keyword));
  }
}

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

function nonNegativeHeaderInteger(header, keyword, fallback = 0) {
  const value = asSafeInteger(header.get(keyword), keyword, fallback);
  if (value < 0) {
    throw new FitsParseError(`${keyword} must not be negative.`);
  }
  return value;
}

function checkedAdd(left, right) {
  if (left > Number.MAX_SAFE_INTEGER - right) {
    throw new FitsParseError("FITS data size exceeds JavaScript's safe integer range.");
  }
  return left + right;
}

function checkedMultiply(left, right) {
  if (left !== 0 && right > Math.floor(Number.MAX_SAFE_INTEGER / left)) {
    throw new FitsParseError("FITS data size exceeds JavaScript's safe integer range.");
  }
  return left * right;
}

export function calculateDataByteLength(header) {
  const naxis = nonNegativeHeaderInteger(header, "NAXIS");
  if (naxis === 0) {
    return 0;
  }

  const extension = String(header.get("XTENSION", "")).trim().toUpperCase();
  const pcount = nonNegativeHeaderInteger(header, "PCOUNT");
  const gcount = nonNegativeHeaderInteger(header, "GCOUNT", 1);

  if (extension === "BINTABLE" || extension === "TABLE") {
    const rowLength = nonNegativeHeaderInteger(header, "NAXIS1");
    const rowCount = nonNegativeHeaderInteger(header, "NAXIS2");
    return checkedMultiply(checkedAdd(checkedMultiply(rowLength, rowCount), pcount), gcount);
  }

  const bitpix = asSafeInteger(header.get("BITPIX"), "BITPIX");
  const bytesPerValue = Math.abs(bitpix) / 8;
  if (!Number.isInteger(bytesPerValue) || bytesPerValue === 0) {
    throw new FitsParseError(`BITPIX ${bitpix} is not a valid FITS image data type.`);
  }

  let values = 1;
  for (let axis = 1; axis <= naxis; axis += 1) {
    values = checkedMultiply(values, nonNegativeHeaderInteger(header, `NAXIS${axis}`));
  }

  return checkedMultiply(checkedMultiply(checkedAdd(values, pcount), gcount), bytesPerValue);
}

export function classifyHdu(header, index) {
  const extension = String(header.get("XTENSION", "")).trim().toUpperCase();
  if (extension === "BINTABLE") {
    return header.has("ZIMAGE") ? "compressed-image" : "binary-table";
  }
  if (extension === "TABLE") {
    return "ascii-table";
  }
  if (extension === "IMAGE" || header.get("NAXIS", 0) > 0) {
    return "image";
  }
  return index === 0 ? "primary" : "unknown";
}