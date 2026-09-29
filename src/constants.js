import { FitsRangeError } from "./errors.js";

export const CARD_SIZE = 80;
export const BLOCK_SIZE = 2880;

export function assertSafeNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new FitsRangeError(`${label} must be a safe non-negative integer; received ${value}.`);
  }
}

export function alignToBlock(byteLength) {
  assertSafeNonNegativeInteger(byteLength, "Byte length");

  const remainder = byteLength % BLOCK_SIZE;
  if (remainder === 0) {
    return byteLength;
  }

  const padding = BLOCK_SIZE - remainder;
  if (byteLength > Number.MAX_SAFE_INTEGER - padding) {
    throw new FitsRangeError("Aligned byte length exceeds JavaScript's safe integer range.");
  }

  return byteLength + padding;
}