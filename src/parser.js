import { BLOCK_SIZE, CARD_SIZE, alignToBlock, assertSafeNonNegativeInteger } from "./constants.js";
import { AsciiTableData } from "./ascii-table.js";
import { FitsParseError, FitsRangeError } from "./errors.js";
import { FitsHeader, calculateDataByteLength, classifyHdu, parseCard } from "./header.js";
import { ImageData } from "./image.js";
import { BlobSource, MemorySource, sourceFrom } from "./source.js";
import { BinaryTableData } from "./table.js";
import { UnsupportedDataUnit } from "./unsupported.js";

const asciiDecoder = new TextDecoder("ascii");

function decodeCard(bytes, offset) {
  return asciiDecoder.decode(bytes.subarray(offset, offset + CARD_SIZE));
}

async function readHeader(source, offset) {
  const cards = [];
  let headerLength = 0;

  while (offset + headerLength < source.size) {
    if (source.size - (offset + headerLength) < BLOCK_SIZE) {
      throw new FitsParseError(`Incomplete FITS header block at byte ${offset + headerLength}.`);
    }

    const block = new Uint8Array(await source.read(offset + headerLength, BLOCK_SIZE));
    for (let cardOffset = 0; cardOffset < BLOCK_SIZE; cardOffset += CARD_SIZE) {
      const card = parseCard(decodeCard(block, cardOffset));
      cards.push(card);
      if (card.isEnd) {
        return {
          header: new FitsHeader(cards),
          byteLength: headerLength + BLOCK_SIZE
        };
      }
    }

    headerLength += BLOCK_SIZE;
  }

  throw new FitsParseError(`Header beginning at byte ${offset} does not contain an END card.`);
}

export class RawDataUnit {
  constructor(hdu) {
    this.hdu = hdu;
  }

  get byteLength() {
    return this.hdu.dataLength;
  }

  async read({ offset = 0, length = this.byteLength - offset } = {}) {
    assertSafeNonNegativeInteger(offset, "Data offset");
    assertSafeNonNegativeInteger(length, "Data length");
    if (offset > this.byteLength || length > this.byteLength - offset) {
      throw new FitsRangeError("Requested data range is outside this HDU.");
    }
    return this.hdu.source.read(this.hdu.dataOffset + offset, length);
  }
}

export class FitsHdu {
  constructor({ source, index, header, headerOffset, headerLength, dataOffset, dataLength }) {
    this.source = source;
    this.index = index;
    this.header = header;
    this.headerOffset = headerOffset;
    this.headerLength = headerLength;
    this.dataOffset = dataOffset;
    this.dataLength = dataLength;
    this.kind = classifyHdu(header, index);
    this.isPrimary = index === 0;
    if (this.kind === "image") {
      this.data = new ImageData(this);
    } else if (this.kind === "binary-table") {
      this.data = new BinaryTableData(this);
    } else if (this.kind === "ascii-table") {
      this.data = new AsciiTableData(this);
    } else if (this.kind === "compressed-image") {
      this.data = new UnsupportedDataUnit(
        this,
        "Compressed-image data requires a codec that is not included in this build."
      );
    } else {
      this.data = new RawDataUnit(this);
    }
  }

  get hasData() {
    return this.dataLength > 0;
  }

  async readRaw() {
    return this.source.read(this.dataOffset, this.dataLength);
  }
}

export class FitsFile {
  constructor(source, hdus) {
    this.source = source;
    this.hdus = Object.freeze(hdus);
  }

  static async fromArrayBuffer(buffer) {
    return parseFits(buffer);
  }

  static async fromBlob(blob) {
    return parseFits(new BlobSource(blob));
  }

  static async fromFile(file) {
    return FitsFile.fromBlob(file);
  }

  static async fromUrl(url, { fetch: fetchImplementation = globalThis.fetch, signal } = {}) {
    if (typeof fetchImplementation !== "function") {
      throw new TypeError("FitsFile.fromUrl requires a Fetch-compatible implementation.");
    }

    const response = await fetchImplementation(url, { signal });
    if (!response.ok) {
      throw new FitsParseError(`Unable to load FITS data: HTTP ${response.status}.`);
    }

    return FitsFile.fromArrayBuffer(await response.arrayBuffer());
  }

  getHdu(index) {
    if (index === undefined) {
      return this.hdus.find((hdu) => hdu.hasData) ?? this.hdus[0];
    }
    return this.hdus[index];
  }

  getHDU(index) {
    return this.getHdu(index);
  }

  getHeader(index) {
    return this.getHdu(index)?.header;
  }

  getDataUnit(index) {
    return this.getHdu(index)?.data;
  }
}

export async function parseFits(input) {
  const source = sourceFrom(input);
  const hdus = [];
  let offset = 0;

  while (offset < source.size) {
    const headerOffset = offset;
    const { header, byteLength: headerLength } = await readHeader(source, headerOffset);
    const dataOffset = headerOffset + headerLength;
    const dataLength = calculateDataByteLength(header);
    const paddedDataLength = alignToBlock(dataLength);

    if (dataOffset > source.size || paddedDataLength > source.size - dataOffset) {
      throw new FitsParseError(`HDU ${hdus.length} declares data beyond the end of the source.`);
    }

    hdus.push(new FitsHdu({
      source,
      index: hdus.length,
      header,
      headerOffset,
      headerLength,
      dataOffset,
      dataLength
    }));

    offset = dataOffset + paddedDataLength;
  }

  if (hdus.length === 0) {
    throw new FitsParseError("A FITS source must contain at least one HDU.");
  }

  return new FitsFile(source, hdus);
}

export { MemorySource };