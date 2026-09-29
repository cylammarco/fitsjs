import assert from "node:assert/strict";
import test from "node:test";

import { FitsFile, parseFits } from "../src/index.js";
import { buildFits, buildHdu, card } from "./helpers/fits-builder.js";

function float64Payload(values) {
  const buffer = new ArrayBuffer(values.length * Float64Array.BYTES_PER_ELEMENT);
  const view = new DataView(buffer);
  values.forEach((value, index) => view.setFloat64(index * Float64Array.BYTES_PER_ELEMENT, value, false));
  return new Uint8Array(buffer);
}

function int64Payload(values) {
  const buffer = new ArrayBuffer(values.length * BigInt64Array.BYTES_PER_ELEMENT);
  const view = new DataView(buffer);
  values.forEach((value, index) => view.setBigInt64(index * BigInt64Array.BYTES_PER_ELEMENT, value, false));
  return new Uint8Array(buffer);
}

function binaryTablePayload() {
  const rowByteLength = 50;
  const heapByteLength = 8;
  const buffer = new ArrayBuffer(rowByteLength + heapByteLength);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setFloat64(0, Math.PI, false);
  view.setBigInt64(8, 9007199254740993n, false);
  bytes.set(new TextEncoder().encode("neb"), 16);
  view.setInt32(19, 2, false);
  view.setInt32(23, 0, false);
  view.setInt16(27, 2, false);
  view.setInt32(29, -99, false);
  view.setFloat64(33, 1.25, false);
  view.setFloat64(41, -0.5, false);
  bytes[49] = 0b10110000;
  view.setInt32(50, -3, false);
  view.setInt32(54, 4, false);

  return new Uint8Array(buffer);
}

function asciiTablePayload() {
  return new TextEncoder().encode("  alpha  9007199254740993  1.25D+01\n");
}

test("scans aligned image and binary-table HDUs", async () => {
  const primary = buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "8"),
    card("NAXIS", "1"),
    card("NAXIS1", "3"),
    card("OBJECT", "'A / B''s target'", "slash stays in value")
  ], Uint8Array.of(4, 5, 6));

  const table = buildHdu([
    card("XTENSION", "'BINTABLE'"),
    card("BITPIX", "8"),
    card("NAXIS", "2"),
    card("NAXIS1", "4"),
    card("NAXIS2", "1"),
    card("PCOUNT", "0"),
    card("GCOUNT", "1"),
    card("TFIELDS", "0")
  ], Uint8Array.of(7, 8, 9, 10));

  const fits = await parseFits(buildFits(primary, table));

  assert.equal(fits.hdus.length, 2);
  assert.equal(fits.hdus[0].kind, "image");
  assert.equal(fits.hdus[0].dataOffset, 2880);
  assert.equal(fits.hdus[0].dataLength, 3);
  assert.equal(fits.hdus[0].header.get("OBJECT"), "A / B's target");
  assert.equal(fits.hdus[1].kind, "binary-table");
  assert.equal(fits.hdus[1].headerOffset, 5760);
  assert.deepEqual([...new Uint8Array(await fits.hdus[1].readRaw())], [7, 8, 9, 10]);
});

test("accepts an ArrayBuffer view without reading surrounding bytes", async () => {
  const file = buildFits(buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "8"),
    card("NAXIS", "0")
  ]));
  const padded = new Uint8Array(file.byteLength + 12);
  padded.set(new Uint8Array(file), 6);

  const fits = await FitsFile.fromArrayBuffer(padded.subarray(6, 6 + file.byteLength));

  assert.equal(fits.hdus.length, 1);
  assert.equal(fits.hdus[0].kind, "primary");
});

test("indexes and decodes a Blob-backed image source", async () => {
  const file = buildFits(buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "8"),
    card("NAXIS", "1"),
    card("NAXIS1", "1")
  ], Uint8Array.of(42)));

  const fits = await FitsFile.fromBlob(new Blob([file], { type: "application/fits" }));

  assert.equal(fits.hdus.length, 1);
  assert.deepEqual([...await fits.hdus[0].data.readImage()], [42]);
});

test("decodes float64 images and exact signed 64-bit image values", async () => {
  const primary = buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "-64"),
    card("NAXIS", "3"),
    card("NAXIS1", "1"),
    card("NAXIS2", "1"),
    card("NAXIS3", "2")
  ], float64Payload([Math.PI, -0.125]));

  const imageExtension = buildHdu([
    card("XTENSION", "'IMAGE'"),
    card("BITPIX", "64"),
    card("NAXIS", "1"),
    card("NAXIS1", "2"),
    card("PCOUNT", "0"),
    card("GCOUNT", "1")
  ], int64Payload([9007199254740993n, -9007199254740993n]));

  const fits = await parseFits(buildFits(primary, imageExtension));
  const firstFrame = await fits.hdus[0].data.readImage();
  const secondFrame = await fits.hdus[0].data.readImage({ frame: 1 });
  const integers = await fits.hdus[1].data.readImage();

  assert.ok(firstFrame instanceof Float64Array);
  assert.equal(firstFrame[0], Math.PI);
  assert.equal(secondFrame[0], -0.125);
  assert.ok(integers instanceof BigInt64Array);
  assert.deepEqual([...integers], [9007199254740993n, -9007199254740993n]);
});

test("applies unsigned and scaled integer image conventions without overflow", async () => {
  const primary = buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "8"),
    card("NAXIS", "1"),
    card("NAXIS1", "1"),
    card("BZERO", "128")
  ], Uint8Array.of(255));
  const imageExtension = buildHdu([
    card("XTENSION", "'IMAGE'"),
    card("BITPIX", "16"),
    card("NAXIS", "1"),
    card("NAXIS1", "2"),
    card("PCOUNT", "0"),
    card("GCOUNT", "1"),
    card("BZERO", "32768")
  ], Uint8Array.of(0x80, 0x00, 0x7f, 0xff));

  const fits = await parseFits(buildFits(primary, imageExtension));
  const scaledBytes = await fits.hdus[0].data.readImage();
  const unsignedWords = await fits.hdus[1].data.readImage();

  assert.ok(scaledBytes instanceof Float64Array);
  assert.deepEqual([...scaledBytes], [383]);
  assert.ok(unsignedWords instanceof Uint16Array);
  assert.deepEqual([...unsignedWords], [0, 65535]);
});

test("decodes float64, BigInt, scaled, complex, bit, and heap table columns", async () => {
  const primary = buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "8"),
    card("NAXIS", "0")
  ]);
  const table = buildHdu([
    card("XTENSION", "'BINTABLE'"),
    card("BITPIX", "8"),
    card("NAXIS", "2"),
    card("NAXIS1", "50"),
    card("NAXIS2", "1"),
    card("PCOUNT", "8"),
    card("GCOUNT", "1"),
    card("TFIELDS", "8"),
    card("TTYPE1", "'FLUX'"),
    card("TFORM1", "'1D'"),
    card("TTYPE2", "'IDENTIFIER'"),
    card("TFORM2", "'1K'"),
    card("TTYPE3", "'LABEL'"),
    card("TFORM3", "'3A'"),
    card("TTYPE4", "'SAMPLES'"),
    card("TFORM4", "'1PJ'"),
    card("TTYPE5", "'SCALED'"),
    card("TFORM5", "'1I'"),
    card("TSCAL5", "2"),
    card("TZERO5", "10"),
    card("TTYPE6", "'MISSING'"),
    card("TFORM6", "'1J'"),
    card("TNULL6", "-99"),
    card("TTYPE7", "'CENTROID'"),
    card("TFORM7", "'1M'"),
    card("TTYPE8", "'FLAGS'"),
    card("TFORM8", "'5X'")
  ], binaryTablePayload());

  const fits = await parseFits(buildFits(primary, table));
  const rows = await fits.hdus[1].data.readRows();
  const row = rows[0];

  assert.equal(row.FLUX, Math.PI);
  assert.equal(row.IDENTIFIER, 9007199254740993n);
  assert.equal(row.LABEL, "neb");
  assert.deepEqual(row.SAMPLES, [-3, 4]);
  assert.equal(row.SCALED, 14);
  assert.equal(row.MISSING, null);
  assert.deepEqual(row.CENTROID, { real: 1.25, imaginary: -0.5 });
  assert.deepEqual(row.FLAGS, [true, false, true, true, false]);
  assert.deepEqual(await fits.hdus[1].data.readColumn("SAMPLES"), [[-3, 4]]);
});

test("decodes ASCII-table text, float, and safe BigInt values", async () => {
  const primary = buildHdu([
    card("SIMPLE", "T"),
    card("BITPIX", "8"),
    card("NAXIS", "0")
  ]);
  const table = buildHdu([
    card("XTENSION", "'TABLE'"),
    card("BITPIX", "8"),
    card("NAXIS", "2"),
    card("NAXIS1", "35"),
    card("NAXIS2", "1"),
    card("PCOUNT", "0"),
    card("GCOUNT", "1"),
    card("TFIELDS", "3"),
    card("TTYPE1", "'NAME'"),
    card("TFORM1", "'A7'"),
    card("TBCOL1", "3"),
    card("TTYPE2", "'ID'"),
    card("TFORM2", "'I16'"),
    card("TBCOL2", "10"),
    card("TTYPE3", "'VALUE'"),
    card("TFORM3", "'D9.3'"),
    card("TBCOL3", "27")
  ], asciiTablePayload());

  const fits = await parseFits(buildFits(primary, table));
  const [row] = await fits.hdus[1].data.readRows();

  assert.equal(row.NAME, "alpha");
  assert.equal(row.ID, 9007199254740993n);
  assert.equal(row.VALUE, 12.5);
});