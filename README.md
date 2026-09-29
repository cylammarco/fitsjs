# FITS.js

Modern, browser-first JavaScript reader for Flexible Image Transport System (FITS) files.

FITS.js reads a local `File` or `Blob` lazily, indexes every header-data unit (HDU), and exposes images and tables through native ESM. The included inspector accepts a dropped FITS file, lists its HDUs, renders standard images, and previews tables.

## Application

[FITS Viewer](https://github.com/cylammarco/fitsjs-viewer) is the companion browser application built on this package. It imports `FitsFile` from `fitsjs` for its image and table workflows, while providing interactive display, plotting, and aperture-photometry tools.

## Install

```sh
npm install fitsjs
```

The package is native ESM and has no runtime dependencies. It supports Node 18+ and targets current Chrome, Safari, Firefox, and Opera; Chromium smoke coverage is included in this rewrite.

## Browser Inspector

Run the local inspector:

```sh
npm run demo
```

Open `http://localhost:4173/`, then choose or drop a FITS file. The inspector reads only headers while indexing a `File`, then loads image frames and table rows on demand.

## Quick Start

```js
import { FitsFile } from "fitsjs";

const fits = await FitsFile.fromFile(fileInput.files[0]);

for (const hdu of fits.hdus) {
  console.log(hdu.index, hdu.kind, hdu.header.get("EXTNAME"));
}

const imageHdu = fits.hdus.find((hdu) => hdu.kind === "image");
const pixels = await imageHdu.data.readImage({ frame: 0 });

const tableHdu = fits.hdus.find((hdu) => hdu.kind === "binary-table");
const rows = await tableHdu.data.readRows({ start: 0, count: 100 });
```

Accepted inputs:

```js
await FitsFile.fromArrayBuffer(buffer);
await FitsFile.fromBlob(blob);
await FitsFile.fromFile(file);
await FitsFile.fromUrl(url); // subject to normal fetch/CORS rules
```

`parseFits(input)` is equivalent to the appropriate in-memory or `Blob`/`File` factory.

## Data Model

`FitsFile` has immutable `hdus`. Each `FitsHdu` exposes:

```js
{
  index,
  kind,        // primary, image, binary-table, ascii-table, compressed-image, unknown
  isPrimary,
  header,      // FitsHeader
  data,        // type-specific lazy data reader
  dataOffset,
  dataLength
}
```

Headers preserve ordered raw cards in `header.cards`. Query the latest matching value with `header.get(key)`, inspect all duplicate cards with `header.getAll(key)`, and test presence with `header.has(key)`.

## Images

`ImageData.readImage()` reads a frame lazily and decodes FITS's required big-endian representation using `DataView`.

```js
const image = hdu.data;
const pixels = await image.readImage({
  frame: 0,
  applyScaling: true,
  integerMode: "bigint"
});

console.log(image.dimensions, image.width, image.height, image.frameCount);
```

Supported standard `BITPIX` values:

| `BITPIX` | Returned type without scaling |
| --- | --- |
| `8` | `Uint8Array` |
| `16` | `Int16Array` |
| `32` | `Int32Array` |
| `64` | `BigInt64Array` |
| `-32` | `Float32Array` |
| `-64` | `Float64Array` |

`BSCALE`, `BZERO`, and `BLANK` are applied by default. Non-identity integer scaling returns `Float64Array`; canonical unsigned integer `BZERO` conventions use the corresponding unsigned typed array, including `BigUint64Array`. Pass `integerMode: "number"` only when intentionally accepting lossy conversion of signed 64-bit values.

For cubes, `image.frames()` is an async iterator over decoded frames.

## Tables

Binary tables support `L`, `X`, `B`, `I`, `J`, `K`, `A`, `E`, `D`, `C`, `M`, plus `P` and `Q` variable-length heap descriptors. `K` values stay `BigInt`; `D` values are decoded as JavaScript `number` from FITS float64 bytes. `TSCALn`, `TZEROn`, `TNULLn`, `TUNITn`, and `TDIMn` are retained or applied where relevant.

```js
const table = hdu.data;
const firstRow = await table.readRow(0);
const rows = await table.readRows({ start: 0, count: 50, columns: ["RA", "DEC"] });
const flux = await table.readColumn("FLUX");
```

ASCII tables support `A`, `I`, `F`, `E`, and `D` formats, including safe `BigInt` promotion for integer fields outside JavaScript's safe-number range.

## Current Limits

- Tiled compressed images are identified as `compressed-image`, but reading them raises `FitsUnsupportedError` until a tested codec module is added.
- Gzip-wrapped FITS files are not decoded; provide the unwrapped FITS bytes instead.
- Random-groups images are explicitly rejected.
- `FitsFile.fromUrl()` currently fetches the full resource; `Blob` and `File` inputs remain range-read and lazy.
- The inspector previews the first 50 table rows and renders a grayscale first image frame by default.

## Development

```sh
npm test
npm run demo
```

The test suite builds FITS buffers in JavaScript and verifies HDU alignment, multi-HDU traversal, float64 image/table values, exact 64-bit integers, scaling, heap arrays, and ASCII tables.

## Migration From 0.x

The global `astro.FITS` callback API, CoffeeScript sources, Cake build, generated `lib/fits.js`, and Jasmine runner were removed.

```js
// Before
new astro.FITS(file, (fits) => {
  const data = fits.getDataUnit();
});

// Now
const fits = await FitsFile.fromFile(file);
const data = fits.getDataUnit();
```

The new API is asynchronous where it reads source bytes and returns native typed arrays and `BigInt` values rather than manual endian-swapped host views.

## License

MIT. See [LICENSE](LICENSE).
