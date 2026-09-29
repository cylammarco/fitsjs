import { FitsFile } from "../src/index.js";

const MAX_TABLE_ROWS = 50;
const MAX_CANVAS_DIMENSION = 2048;

const elements = {
  dropZone: document.querySelector("#drop-zone"),
  dropLabel: document.querySelector("#drop-label"),
  fileInput: document.querySelector("#file-input"),
  fileStatus: document.querySelector("#file-status"),
  workspace: document.querySelector("#workspace"),
  hduCount: document.querySelector("#hdu-count"),
  hduList: document.querySelector("#hdu-list"),
  detailKind: document.querySelector("#detail-kind"),
  detailTitle: document.querySelector("#detail-title"),
  detailSize: document.querySelector("#detail-size"),
  viewerStatus: document.querySelector("#viewer-status"),
  frameControls: document.querySelector("#frame-controls"),
  frameInput: document.querySelector("#frame-input"),
  frameCount: document.querySelector("#frame-count"),
  imageView: document.querySelector("#image-view"),
  imageCanvas: document.querySelector("#image-canvas"),
  imageMeta: document.querySelector("#image-meta"),
  tableView: document.querySelector("#table-view"),
  tableHead: document.querySelector("#table-head"),
  tableBody: document.querySelector("#table-body"),
  headerCards: document.querySelector("#header-cards")
};

const state = {
  fits: null,
  selectedIndex: 0,
  frame: 0
};

function formatBytes(byteLength) {
  if (byteLength < 1024) {
    return `${byteLength} B`;
  }
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = byteLength;
  let index = -1;
  do {
    value /= 1024;
    index += 1;
  } while (value >= 1024 && index < units.length - 1);
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

function formatValue(value) {
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "";
  }
  if (typeof value === "bigint") {
    return `${value}n`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(formatValue).join(", ")}]`;
  }
  if (typeof value === "object") {
    return Object.entries(value).map(([key, entry]) => `${key}: ${formatValue(entry)}`).join(", ");
  }
  if (typeof value === "number" && Number.isNaN(value)) {
    return "NaN";
  }
  return String(value);
}

function humanKind(kind) {
  return kind.replace(/-/g, " ");
}

function hduLabel(hdu) {
  return hdu.header.get("EXTNAME") || (hdu.isPrimary ? "Primary HDU" : `HDU ${hdu.index}`);
}

function setStatus(message, { error = false } = {}) {
  elements.viewerStatus.textContent = message;
  elements.viewerStatus.classList.toggle("is-error", error);
}

function clearView() {
  elements.imageView.hidden = true;
  elements.tableView.hidden = true;
  elements.frameControls.hidden = true;
  elements.imageMeta.textContent = "";
  elements.tableHead.replaceChildren();
  elements.tableBody.replaceChildren();
}

function renderHduList() {
  elements.hduCount.textContent = `${state.fits.hdus.length} ${state.fits.hdus.length === 1 ? "HDU" : "HDUs"}`;
  elements.hduList.replaceChildren();

  for (const hdu of state.fits.hdus) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hdu-tab";
    button.id = `hdu-tab-${hdu.index}`;
    button.role = "tab";
    button.setAttribute("aria-selected", String(hdu.index === state.selectedIndex));
    button.setAttribute("aria-controls", "detail-title");
    button.innerHTML = `<span class="hdu-index">${String(hdu.index).padStart(2, "0")}</span><span class="hdu-tab-copy"><span class="hdu-kind">${humanKind(hdu.kind)}</span><span class="hdu-name"></span></span>`;
    button.querySelector(".hdu-name").textContent = hduLabel(hdu);
    button.addEventListener("click", () => selectHdu(hdu.index));
    elements.hduList.append(button);
  }
}

function renderHeader(hdu) {
  elements.headerCards.textContent = hdu.header.cards.map((card) => card.raw).join("\n");
}

function renderDetailHeading(hdu) {
  elements.detailKind.textContent = humanKind(hdu.kind);
  elements.detailTitle.textContent = hduLabel(hdu);
  elements.detailSize.textContent = formatBytes(hdu.dataLength);
  renderHeader(hdu);
}

function valueRange(values) {
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const numericValue = Number(value);
    if (Number.isFinite(numericValue)) {
      minimum = Math.min(minimum, numericValue);
      maximum = Math.max(maximum, numericValue);
    }
  }
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
    return { minimum: 0, maximum: 1 };
  }
  return { minimum, maximum: maximum === minimum ? minimum + 1 : maximum };
}

function drawImage(values, image) {
  const width = image.width;
  const height = image.height;
  if (width === 0 || height === 0) {
    throw new Error("Image has no displayable dimensions.");
  }

  const scale = Math.min(1, MAX_CANVAS_DIMENSION / Math.max(width, height));
  const canvasWidth = Math.max(1, Math.floor(width * scale));
  const canvasHeight = Math.max(1, Math.floor(height * scale));
  const context = elements.imageCanvas.getContext("2d", { alpha: false });
  const output = context.createImageData(canvasWidth, canvasHeight);
  const { minimum, maximum } = valueRange(values);

  for (let y = 0; y < canvasHeight; y += 1) {
    const sourceY = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < canvasWidth; x += 1) {
      const sourceX = Math.min(width - 1, Math.floor(x / scale));
      const value = Number(values[sourceY * width + sourceX]);
      const normalised = Number.isFinite(value) ? Math.max(0, Math.min(1, (value - minimum) / (maximum - minimum))) : 0;
      const intensity = Math.round(normalised * 255);
      const pixelOffset = (y * canvasWidth + x) * 4;
      output.data[pixelOffset] = intensity;
      output.data[pixelOffset + 1] = intensity;
      output.data[pixelOffset + 2] = intensity;
      output.data[pixelOffset + 3] = 255;
    }
  }

  elements.imageCanvas.width = canvasWidth;
  elements.imageCanvas.height = canvasHeight;
  context.putImageData(output, 0, 0);
  elements.imageMeta.textContent = `${width} x ${height} | ${values.constructor.name} | ${formatValue(minimum)} to ${formatValue(maximum)}`;
}

function renderTable(columns, rows) {
  const headerRow = document.createElement("tr");
  for (const column of columns) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = column.name;
    headerRow.append(cell);
  }
  elements.tableHead.replaceChildren(headerRow);

  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    const tableRow = document.createElement("tr");
    for (const column of columns) {
      const cell = document.createElement("td");
      cell.textContent = formatValue(row[column.name]);
      cell.title = cell.textContent;
      tableRow.append(cell);
    }
    fragment.append(tableRow);
  }
  elements.tableBody.replaceChildren(fragment);
}

async function renderImage(hdu) {
  const image = hdu.data;
  elements.frameControls.hidden = image.frameCount <= 1;
  elements.frameInput.max = String(Math.max(0, image.frameCount - 1));
  elements.frameInput.value = String(state.frame);
  elements.frameCount.textContent = `of ${image.frameCount}`;
  setStatus(`Reading frame ${state.frame}`);
  const values = await image.readImage({ frame: state.frame });
  drawImage(values, image);
  elements.imageView.hidden = false;
  setStatus(`${values.length.toLocaleString()} samples`);
}

async function renderTablePreview(hdu) {
  const table = hdu.data;
  const count = Math.min(table.rowCount, MAX_TABLE_ROWS);
  setStatus(`Reading ${count} of ${table.rowCount.toLocaleString()} rows`);
  const rows = await table.readRows({ count });
  renderTable(table.columns, rows);
  elements.tableView.hidden = false;
  setStatus(`${table.columns.length} columns | ${table.rowCount.toLocaleString()} rows`);
}

async function selectHdu(index) {
  if (!state.fits) {
    return;
  }
  state.selectedIndex = index;
  state.frame = 0;
  const hdu = state.fits.hdus[index];
  renderHduList();
  renderDetailHeading(hdu);
  clearView();

  try {
    if (hdu.kind === "image") {
      await renderImage(hdu);
    } else if (hdu.kind === "binary-table" || hdu.kind === "ascii-table") {
      await renderTablePreview(hdu);
    } else if (hdu.kind === "compressed-image") {
      setStatus("Compressed-image preview requires a codec-enabled build.", { error: true });
    } else {
      setStatus(hdu.hasData ? "Raw data unit" : "Header-only HDU");
    }
  } catch (error) {
    setStatus(error.message, { error: true });
  }
}

async function loadFile(file) {
  if (!file) {
    return;
  }
  elements.fileStatus.textContent = `Loading ${file.name || "FITS data"}`;
  elements.dropLabel.textContent = file.name || "FITS data";
  elements.workspace.hidden = true;
  clearView();

  try {
    state.fits = await FitsFile.fromFile(file);
    state.selectedIndex = 0;
    state.frame = 0;
    elements.fileStatus.textContent = `${file.name || "FITS data"} | ${formatBytes(file.size)} | ${state.fits.hdus.length} HDUs`;
    elements.workspace.hidden = false;
    await selectHdu(0);
  } catch (error) {
    state.fits = null;
    elements.fileStatus.textContent = error.message;
    setStatus(error.message, { error: true });
  }
}

elements.fileInput.addEventListener("change", (event) => loadFile(event.target.files?.[0]));
elements.frameInput.addEventListener("change", async () => {
  if (!state.fits) {
    return;
  }
  const hdu = state.fits.hdus[state.selectedIndex];
  const nextFrame = Number(elements.frameInput.value);
  if (!Number.isSafeInteger(nextFrame) || nextFrame < 0 || nextFrame >= hdu.data.frameCount) {
    elements.frameInput.value = String(state.frame);
    return;
  }
  state.frame = nextFrame;
  clearView();
  try {
    await renderImage(hdu);
  } catch (error) {
    setStatus(error.message, { error: true });
  }
});

for (const eventName of ["dragenter", "dragover"]) {
  elements.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    elements.dropZone.classList.add("is-dragging");
  });
}

for (const eventName of ["dragleave", "drop"]) {
  elements.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    elements.dropZone.classList.remove("is-dragging");
  });
}

elements.dropZone.addEventListener("drop", (event) => loadFile(event.dataTransfer?.files?.[0]));