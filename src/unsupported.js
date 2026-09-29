import { FitsUnsupportedError } from "./errors.js";

export class UnsupportedDataUnit {
  constructor(hdu, reason) {
    this.hdu = hdu;
    this.reason = reason;
  }

  get byteLength() {
    return this.hdu.dataLength;
  }

  async read() {
    throw new FitsUnsupportedError(this.reason);
  }
}