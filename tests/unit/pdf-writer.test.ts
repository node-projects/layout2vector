import { expect, test } from "@playwright/test";
import * as fs from "node:fs";
import { deflateSync } from "node:zlib";
import type { FontAssetCollection } from "../../src/font-assets.js";
import { renderIR } from "../../src/pipeline.js";
import { parseTTF } from "../../src/ttf-parser.js";
import type { IRNode, Quad } from "../../src/types.js";
import { PDFWriter } from "../../src/writers/pdf-writer.js";

const RED_PIXEL_JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AKwA//9k=";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let value = 0xFFFFFFFF;
  for (const byte of bytes) {
    value = CRC32_TABLE[(value ^ byte) & 0xFF] ^ (value >>> 8);
  }
  return (value ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(data.length, 0);

  const crcBytes = Buffer.alloc(4);
  crcBytes.writeUInt32BE(crc32(Buffer.concat([typeBytes, Buffer.from(data)])), 0);

  return Buffer.concat([lengthBytes, typeBytes, Buffer.from(data), crcBytes]);
}

function createTransparentPngDataUrl(): string {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const rawScanlines = Buffer.from([
    0,
    255, 0, 0, 255,
    0, 0, 0, 0,
    0,
    0, 0, 0, 0,
    255, 0, 0, 255,
  ]);
  const idat = deflateSync(rawScanlines);
  const pngBytes = Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${pngBytes.toString("base64")}`;
}

const TRANSPARENT_PIXEL_PNG = createTransparentPngDataUrl();

function createOpaqueRedGifDataUrl(): string {
  const gifBytes = Buffer.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    0x01, 0x00, 0x01, 0x00,
    0x80, 0x00, 0x00,
    0xFF, 0x00, 0x00,
    0x00, 0x00, 0x00,
    0x2C,
    0x00, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x01, 0x00,
    0x00,
    0x02,
    0x02,
    0x44, 0x01,
    0x00,
    0x3B,
  ]);
  return `data:image/gif;base64,${gifBytes.toString("base64")}`;
}

const OPAQUE_RED_GIF = createOpaqueRedGifDataUrl();

function firstExisting(paths: string[]): string | null {
  for (const filePath of paths) {
    if (fs.existsSync(filePath)) return filePath;
  }
  return null;
}

function loadSystemFontBytes(): Uint8Array | null {
  const filePath = firstExisting([
    "C:\\Windows\\Fonts\\arial.ttf",
    "C:\\Windows\\Fonts\\segoeui.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
  ]);
  return filePath ? new Uint8Array(fs.readFileSync(filePath)) : null;
}

function loadSystemFontPair(): { regular: Uint8Array; bold: Uint8Array } | null {
  const candidates: Array<[string, string]> = [
    ["C:\\Windows\\Fonts\\arial.ttf", "C:\\Windows\\Fonts\\arialbd.ttf"],
    ["C:\\Windows\\Fonts\\segoeui.ttf", "C:\\Windows\\Fonts\\segoeuib.ttf"],
    ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
    ["/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"],
  ];

  for (const [regularPath, boldPath] of candidates) {
    if (!fs.existsSync(regularPath) || !fs.existsSync(boldPath)) continue;
    return {
      regular: new Uint8Array(fs.readFileSync(regularPath)),
      bold: new Uint8Array(fs.readFileSync(boldPath)),
    };
  }

  return null;
}

async function createWoffBytes(fontBytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const { createFont } = await import("fonteditor-core");
    const input = new Uint8Array(fontBytes.byteLength);
    input.set(fontBytes);
    const font = createFont(input.buffer, { type: "ttf" });
    const woff = font.write({ type: "woff" });
    return woff instanceof Uint8Array
      ? woff
      : typeof woff === "string"
        ? new TextEncoder().encode(woff)
        : new Uint8Array(woff);
  } catch {
    return null;
  }
}

function createFontAssetCollection(faces: FontAssetCollection["faces"]): FontAssetCollection {
  return { faces };
}

function createTextNode(text: string, y: number, family: string, weight?: string): IRNode {
  return {
    type: "text",
    quad: [
      { x: 4, y },
      { x: 110, y },
      { x: 110, y: y + 16 },
      { x: 4, y: y + 16 },
    ],
    text,
    style: {
      color: "rgb(36, 41, 46)",
      fontSize: "16px",
      fontFamily: family,
      fontWeight: weight,
    },
    zIndex: 0,
  };
}

const chipQuad: Quad = [
  { x: 0, y: 0 },
  { x: 42.2833, y: 0 },
  { x: 42.2833, y: 18.7667 },
  { x: 0, y: 18.7667 },
];

const textQuad: Quad = [
  { x: 4.7667, y: 2.3833 },
  { x: 37.5167, y: 2.3833 },
  { x: 37.5167, y: 16.3833 },
  { x: 4.7667, y: 16.3833 },
];

function createCodeChipNodes(): IRNode[] {
  return [
    {
      type: "polygon",
      points: chipQuad,
      style: {
        fill: "rgba(101, 108, 118, 0.2)",
        borderRadius: "6px",
      },
      zIndex: 0,
    },
    {
      type: "text",
      quad: textQuad,
      text: "TOP_N",
      style: {
        color: "rgb(36, 41, 46)",
        fontSize: "11.9px",
        fontFamily: "Monaspace Neon, ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, Liberation Mono, monospace",
      },
      zIndex: 1,
    },
  ];
}

function createOversizedPillNodes(): IRNode[] {
  return [{
    type: "polygon",
    points: [
      { x: 10, y: 10 },
      { x: 150, y: 10 },
      { x: 150, y: 45 },
      { x: 10, y: 45 },
    ],
    style: {
      fill: "rgba(255, 255, 255, 0.76)",
      borderRadius: "999px",
    },
    zIndex: 0,
  }];
}

function createOutlinedPillNodes(): IRNode[] {
  return [{
    type: "polygon",
    points: [
      { x: 10, y: 10 },
      { x: 150, y: 10 },
      { x: 150, y: 45 },
      { x: 10, y: 45 },
    ],
    style: {
      fill: "rgba(255, 255, 255, 0.76)",
      borderRadius: "999px",
      outlineColor: "rgb(10, 20, 30)",
      outlineWidth: "2px",
      outlineStyle: "solid",
      outlineOffset: "3px",
    },
    zIndex: 0,
  }];
}

function createCircularBadgeShadowNodes(): IRNode[] {
  return [{
    type: "polygon",
    points: [
      { x: 10, y: 10 },
      { x: 26, y: 10 },
      { x: 26, y: 26 },
      { x: 10, y: 26 },
    ],
    style: {
      fill: "rgb(13, 17, 23)",
      color: "rgb(171, 125, 248)",
      borderRadius: "9999px",
      boxShadow: "rgb(1, 4, 9) 0px 0px 0px 2px",
    },
    zIndex: 0,
  }];
}

test.describe("PDF writer regressions", () => {
  test("preserves rgba fill alpha and fits extracted monospace text widths", async () => {
    const writer = new PDFWriter({ pageWidth: 20, pageHeight: 20 });
    const pdf = await renderIR(createCodeChipNodes(), writer);

    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");

    expect(content).toContain("/ca 0.2");
    expect(content).toContain("TOP_N");
    expect(content).toMatch(/\bTz\b/);
  });

  test("falls back to Adobe Symbol for characters outside WinAnsi within ordinary PDF text", async () => {
    const pdf = await renderIR(
      [
        createTextNode("↓ A  → B  ↑ C  ← D", 4, "Arial", "bold"),
        createTextNode("−6", 22, "Arial", "bold"),
        createTextNode("∑Ω∞⇔ 50%", 40, "Arial", "bold"),
      ],
      new PDFWriter(),
    );
    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");
    const [regular, symbols] = ["Helvetica-Bold", "Symbol"].map(font => {
      const number = content.match(new RegExp(`(\\d+) 0 obj\\s*<<[^>]*?/BaseFont /${font}\\b`))?.[1];
      expect(number).toBeDefined();
      return content.match(new RegExp(`/(F\\d+) ${number} 0 R`))?.[1];
    });
    expect(content.match(/BT\r?\n[^]*?ET/)?.[0]).toMatch(new RegExp(
      `/${symbols} 12 Tf\\s+<af> Tj\\s+/${regular} 12 Tf\\s+\\( A  \\) Tj\\s+/${symbols} 12 Tf\\s+<ae> Tj`,
    ));
    for (const byte of ["ad", "ac"]) expect(content).toContain(`<${byte}> Tj`);
    expect(content).toMatch(new RegExp(`/${symbols} 12 Tf\\s+<2d> Tj\\s+/${regular} 12 Tf\\s+\\(6\\) Tj`));
    expect(content).toMatch(new RegExp(`/${symbols} 12 Tf\\s+<e557a5db> Tj\\s+/${regular} 12 Tf\\s+\\( 50%\\) Tj`));
    expect(content).not.toContain("? A");
    expect(content).not.toContain("?6");
  });

  test("maps supplementary embedded glyphs back to UTF-16 for PDF text extraction", async () => {
    const fontPath = firstExisting([
      "C:\\Windows\\Fonts\\seguiemj.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]);
    test.skip(!fontPath, "No test font with supplementary symbols found.");
    const font = fs.readFileSync(fontPath!);
    const pdf = await renderIR([createTextNode("😀", 4, "Arial")], new PDFWriter({ defaultFont: font }));
    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");
    expect(content).toMatch(/beginbfchar\r?\n<[0-9A-F]{4}> <D83DDE00>/);
  });

  test("does not map Segoe UI Symbol fallback stacks to the Symbol font", async () => {
    const writer = new PDFWriter({ pageWidth: 60, pageHeight: 30 });
    const pdf = await renderIR([{
      type: "text",
      quad: [
        { x: 4, y: 4 },
        { x: 110, y: 4 },
        { x: 110, y: 20 },
        { x: 4, y: 20 },
      ],
      text: "Forum 123",
      style: {
        color: "rgb(36, 41, 46)",
        fontSize: "16px",
        fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", "Liberation Sans", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
      },
      zIndex: 0,
    } satisfies IRNode], writer);

    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");

    expect(content).toContain("/BaseFont /Helvetica");
    expect(content).not.toContain("/BaseFont /Symbol");
  });

  test("does not auto-convert WOFF font assets without enabling fonteditor-core", async () => {
    const fontBytes = loadSystemFontBytes();
    test.skip(!fontBytes, "No usable system TTF font found on this machine.");

    const woffBytes = await createWoffBytes(fontBytes!);
    test.skip(!woffBytes, "fonteditor-core is not installed.");
    if (!woffBytes) return;

    const writer = new PDFWriter({
      pageWidth: 60,
      pageHeight: 30,
      fontAssets: createFontAssetCollection([{
        family: "HC Pdf Woff",
        sources: [{ format: "woff", mimeType: "font/woff", data: woffBytes }],
      }]),
    });

    const pdf = await renderIR([createTextNode("Woff", 4, "HC Pdf Woff", "400")], writer);
    await pdf.finalize();

    const content = Buffer.from(pdf.toBytes()).toString("latin1");
    expect(content).toContain("/BaseFont /Helvetica");
    expect(content).not.toContain("/FontFile2");
  });

  test("embeds WOFF font assets when fonteditor-core conversion is enabled", async () => {
    const fontBytes = loadSystemFontBytes();
    test.skip(!fontBytes, "No usable system TTF font found on this machine.");

    const woffBytes = await createWoffBytes(fontBytes!);
    test.skip(!woffBytes, "fonteditor-core is not installed.");
    if (!woffBytes) return;

    const writer = new PDFWriter({
      pageWidth: 60,
      pageHeight: 30,
      fontAssets: createFontAssetCollection([{
        family: "HC Pdf Woff",
        sources: [{ format: "woff", mimeType: "font/woff", data: woffBytes }],
      }]),
      useFontEditorCore: true,
    });

    const pdf = await renderIR([createTextNode("Woff", 4, "HC Pdf Woff", "400")], writer);
    await pdf.finalize();

    const content = Buffer.from(pdf.toBytes()).toString("latin1");
    expect(content).toContain("/FontFile2");
    expect(content).toContain("/CIDFontType2");
  });

  test("keeps multiple custom font weights distinct within one family", async () => {
    const pair = loadSystemFontPair();
    test.skip(!pair, "No usable regular/bold TTF font pair found on this machine.");

    const regularParsed = parseTTF(pair!.regular);
    const boldParsed = parseTTF(pair!.bold);
    test.skip(regularParsed.postScriptName === boldParsed.postScriptName, "Font pair did not expose distinct PostScript names.");

    const writer = new PDFWriter({
      pageWidth: 80,
      pageHeight: 40,
      fontAssets: createFontAssetCollection([
        {
          family: "HC Weight Family",
          weight: "400",
          style: "normal",
          sources: [{ format: "ttf", mimeType: "font/ttf", data: pair!.regular }],
        },
        {
          family: "HC Weight Family",
          weight: "700",
          style: "normal",
          sources: [{ format: "ttf", mimeType: "font/ttf", data: pair!.bold }],
        },
      ]),
    });

    const pdf = await renderIR([
      createTextNode("Regular", 4, "HC Weight Family", "400"),
      createTextNode("Bold", 24, "HC Weight Family", "700"),
    ], writer);
    await pdf.finalize();

    const content = Buffer.from(pdf.toBytes()).toString("latin1");
    expect(content).toContain(`/${regularParsed.postScriptName}`);
    expect(content).toContain(`/${boldParsed.postScriptName}`);
  });

  test("scales oversized pill radii without collapsing rounded rectangles into ellipses", async () => {
    const writer = new PDFWriter({ pageWidth: 60, pageHeight: 60 });
    const pdf = await renderIR(createOversizedPillNodes(), writer);

    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");

    expect(content).toMatch(/20\.625 162\.6 m\s+99\.375 162\.6 l/);
    expect(content).not.toMatch(/59\.0625 162\.6 m\s+59\.0625 162\.6 l/);
  });

  test("emits outline stroke operations for pill shapes", async () => {
    const writer = new PDFWriter({ pageWidth: 60, pageHeight: 60 });
    const pdf = await renderIR(createOutlinedPillNodes(), writer);

    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");

    expect(content).toContain("0.0392 0.0784 0.1176 RG");
    expect(content).toContain("1.5 w");
    expect(content).toMatch(/20\.625 165\.6 m\s+99\.375 165\.6 l/);
  });

  test("renders sharp outer box shadows with rounded corners for circular badges", async () => {
    const writer = new PDFWriter({ pageWidth: 30, pageHeight: 30 });
    await renderIR(createCircularBadgeShadowNodes(), writer);

    const ops = ((writer as any).ops as string[]).join("\n");
    expect(ops.match(/\bc\b/g)?.length ?? 0).toBeGreaterThanOrEqual(8);
  });

  test("clips rounded images before drawing JPEG XObjects", async () => {
    const writer = new PDFWriter({ pageWidth: 60, pageHeight: 60 });
    const pdf = await renderIR([{
      type: "image",
      quad: [
        { x: 10, y: 10 },
        { x: 42, y: 10 },
        { x: 42, y: 42 },
        { x: 10, y: 42 },
      ],
      dataUrl: RED_PIXEL_JPEG,
      width: 1,
      height: 1,
      style: {
        borderRadius: "50%",
      },
      zIndex: 0,
    } satisfies IRNode], writer);

    await pdf.finalize();
    const ops = ((writer as any).ops as string[]).join("\n");

    expect(ops).toContain("/Im1 Do");
    expect(ops).toContain("W n");
    expect(ops.match(/\bc\b/g)?.length ?? 0).toBe(4);
  });

  test("uses a soft mask for transparent PNG images even when rgbData is present", async () => {
    const writer = new PDFWriter({ pageWidth: 30, pageHeight: 30 });
    const pdf = await renderIR([{
      type: "image",
      quad: [
        { x: 5, y: 5 },
        { x: 21, y: 5 },
        { x: 21, y: 21 },
        { x: 5, y: 21 },
      ],
      dataUrl: TRANSPARENT_PIXEL_PNG,
      width: 2,
      height: 2,
      rgbData: [
        255, 0, 0,
        255, 255, 255,
        255, 255, 255,
        255, 0, 0,
      ],
      style: {},
      zIndex: 0,
    } satisfies IRNode], writer);

    await pdf.finalize();
    const content = Buffer.from(pdf.toBytes()).toString("latin1");

    expect(content).toContain("/SMask");
    expect(content).toContain("/ColorSpace /DeviceGray");
    expect(content.match(/\/Subtype \/Image/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  test("embeds GIF data URLs even when rgbData is absent", async () => {
    const writer = new PDFWriter({ pageWidth: 20, pageHeight: 20 });
    await renderIR([{
      type: "image",
      quad: [
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        { x: 10, y: 10 },
        { x: 2, y: 10 },
      ],
      dataUrl: OPAQUE_RED_GIF,
      width: 1,
      height: 1,
      style: {},
      zIndex: 0,
    } satisfies IRNode], writer);

    const images = (writer as any).images as Array<{ data: Uint8Array; filter: string | null }>;

    expect(images).toHaveLength(1);
    expect(images[0].filter).toBeNull();
    expect(Array.from(images[0].data)).toEqual([255, 0, 0]);
  });

  test("applies supported CSS color filters to embedded image RGB data", async () => {
    const writer = new PDFWriter({ pageWidth: 20, pageHeight: 20 });
    await renderIR([{
      type: "image",
      quad: [
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        { x: 10, y: 10 },
        { x: 2, y: 10 },
      ],
      dataUrl: RED_PIXEL_JPEG,
      width: 1,
      height: 1,
      rgbData: [255, 0, 0],
      style: {
        filter: "invert(100%)",
      },
      zIndex: 0,
    } satisfies IRNode], writer);

    const images = (writer as any).images as Array<{ data: Uint8Array; filter: string | null }>;

    expect(images).toHaveLength(1);
    expect(images[0].filter).toBeNull();
    expect(Array.from(images[0].data)).toEqual([0, 255, 255]);
  });

  test("renders inset box shadows as clipped even-odd fills", async () => {
    const writer = new PDFWriter({ pageWidth: 30, pageHeight: 20 });
    await renderIR([{
      type: "polygon",
      points: [
        { x: 4, y: 4 },
        { x: 24, y: 4 },
        { x: 24, y: 14 },
        { x: 4, y: 14 },
      ],
      style: {
        fill: "rgb(128, 128, 128)",
        boxShadow: "inset 0px 3px 0px rgb(233, 30, 99)",
      },
      zIndex: 0,
    } satisfies IRNode], writer);

    const ops = ((writer as any).ops as string[]).join("\n");
    const grayFillIndex = ops.indexOf("0.502 0.502 0.502 rg");
    const pinkFillIndex = ops.lastIndexOf("0.9137 0.1176 0.3882 rg");

    expect(ops).toContain("0.9137 0.1176 0.3882 rg");
    expect(ops).toContain("f*");
    expect(grayFillIndex).toBeGreaterThanOrEqual(0);
    expect(pinkFillIndex).toBeGreaterThan(grayFillIndex);
  });
});
