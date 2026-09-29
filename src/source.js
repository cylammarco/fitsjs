import { assertSafeNonNegativeInteger } from "./constants.js";
import { FitsRangeError } from "./errors.js";

function validateRange(size, offset, length) {
  assertSafeNonNegativeInteger(offset, "Read offset");
  assertSafeNonNegativeInteger(length, "Read length");

  if (offset > size || length > size - offset) {
    throw new FitsRangeError(`Read range ${offset}:${offset + length} is outside a ${size}-byte source.`);
  }
}

function isBlob(value) {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

export class MemorySource {
  constructor(input) {
    if (input instanceof ArrayBuffer) {
      this.bytes = new Uint8Array(input);
    } else if (ArrayBuffer.isView(input)) {
      this.bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else {
      throw new TypeError("MemorySource expects an ArrayBuffer or typed-array view.");
    }
  }

  get size() {
    return this.bytes.byteLength;
  }

  async read(offset, length) {
    validateRange(this.size, offset, length);
    return this.bytes.slice(offset, offset + length).buffer;
  }
}

export class BlobSource {
  constructor(blob) {
    if (!isBlob(blob)) {
      throw new TypeError("BlobSource expects a Blob or File.");
    }

    this.blob = blob;
  }

  get size() {
    return this.blob.size;
  }

  async read(offset, length) {
    validateRange(this.size, offset, length);
    return this.blob.slice(offset, offset + length).arrayBuffer();
  }
}

export function sourceFrom(input) {
  if (input instanceof MemorySource || input instanceof BlobSource) {
    return input;
  }

  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return new MemorySource(input);
  }

  if (isBlob(input)) {
    return new BlobSource(input);
  }

  throw new TypeError("FITS input must be an ArrayBuffer, typed-array view, Blob, or File.");
}