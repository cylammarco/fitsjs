export class FitsError extends Error {
  constructor(message, code = "FITS_ERROR") {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
  }
}

export class FitsParseError extends FitsError {
  constructor(message) {
    super(message, "FITS_PARSE_ERROR");
  }
}

export class FitsRangeError extends FitsError {
  constructor(message) {
    super(message, "FITS_RANGE_ERROR");
  }
}

export class FitsUnsupportedError extends FitsError {
  constructor(message) {
    super(message, "FITS_UNSUPPORTED");
  }
}