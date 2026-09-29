const encoder = new TextEncoder();
const BLOCK_SIZE = 2880;

function toBytes(text) {
  return encoder.encode(text);
}

function padBytes(bytes, multiple = BLOCK_SIZE) {
  const paddedLength = Math.ceil(bytes.length / multiple) * multiple;
  const padded = new Uint8Array(paddedLength);
  padded.fill(32);
  padded.set(bytes);
  return padded;
}

function concat(parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function card(keyword, value, comment = "") {
  const key = keyword.padEnd(8, " ").slice(0, 8);
  const body = value === undefined ? key : `${key}= ${value}${comment ? ` / ${comment}` : ""}`;
  return body.padEnd(80, " ").slice(0, 80);
}

export function buildHdu(cards, payload = new Uint8Array()) {
  const header = padBytes(toBytes([...cards, "END"].map((line) => line.padEnd(80, " ").slice(0, 80)).join("")));
  return concat([header, padBytes(payload)]);
}

export function buildFits(...hdus) {
  const bytes = concat(hdus);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}