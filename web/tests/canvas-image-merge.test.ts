import { afterAll, afterEach, expect, test } from "bun:test";

import type { LoadedMergeImage } from "../src/lib/canvas/canvas-image-merge";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});
const { compressMergedCanvas, getMergeImageSources, getMergeLayout, MERGED_IMAGE_MAX_BYTES, mergeImages } = await import("../src/lib/canvas/canvas-image-merge");

const originalDocument = globalThis.document;
afterEach(() => {
    if (originalDocument) globalThis.document = originalDocument;
    else Reflect.deleteProperty(globalThis, "document");
});

function node(id: string, title = id, groupId?: string): CanvasNodeData {
    return { id, title, type: CanvasNodeType.Image, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: `blob:${id}`, groupId } };
}

test("five images form three cells above two centered cells", () => {
    const result = getMergeLayout(Array.from({ length: 5 }, () => ({ width: 100, height: 80 })), { layout: "grid", showNames: false });
    expect([result.width, result.height]).toEqual([300, 160]);
    expect(result.cells.map(({ x, y }) => [x, y])).toEqual([[0, 0], [100, 0], [200, 0], [50, 80], [150, 80]]);
});

test("mixed aspect ratios keep their complete original dimensions in every layout", () => {
    const sizes = [{ width: 400, height: 200 }, { width: 100, height: 600 }];
    for (const layout of ["grid", "horizontal", "vertical"] as const) {
        const result = getMergeLayout(sizes, { layout, showNames: true });
        result.cells.forEach((cell, index) => {
            expect([cell.width, cell.height]).toEqual([sizes[index].width, sizes[index].height]);
            expect(cell.x).toBeGreaterThanOrEqual(0);
            expect(cell.y).toBeGreaterThanOrEqual(0);
            expect(cell.x + cell.width).toBeLessThanOrEqual(result.width);
            expect(cell.y + cell.height).toBeLessThan(cell.labelY);
            expect(cell.labelY).toBeLessThan(result.height);
        });
    }
});

test("horizontal and vertical layouts include all selected images", () => {
    const sizes = Array.from({ length: 5 }, () => ({ width: 100, height: 80 }));
    expect(getMergeLayout(sizes, { layout: "horizontal", showNames: false }).width).toBe(500);
    expect(getMergeLayout(sizes, { layout: "vertical", showNames: false }).height).toBe(400);
    expect(() => getMergeLayout([], { layout: "grid", showNames: false })).toThrow();
    expect(() => getMergeLayout([{ width: 1, height: 1 }, { width: 0, height: 2 }], { layout: "grid", showNames: false })).toThrow();
});

test("selection expands nested groups, ignores text and deduplicates selected children", () => {
    const group = { ...node("group"), type: CanvasNodeType.Group };
    const nested = { ...node("nested", "nested", "group"), type: CanvasNodeType.Group };
    const text = { ...node("text", "text", "group"), type: CanvasNodeType.Text };
    const sources = getMergeImageSources([node("outside"), node("child", "child", "nested"), nested, group, text], new Set(["group", "child"]));
    expect(sources.map(({ id }) => id)).toEqual(["child"]);
});

test("a selected image group expands its available slots without duplicating the primary", () => {
    const parent = node("batch");
    parent.metadata!.images = ["a", "b", "empty"].map((id) => ({ id, status: "success", content: id === "empty" ? "" : `blob:${id}`, naturalWidth: 100, naturalHeight: 100, bytes: 1, mimeType: "image/png" }));
    expect(getMergeImageSources([parent], new Set([parent.id])).map(({ url }) => url)).toEqual(["blob:a", "blob:b"]);
});

test("same scene views are ordered by their identity while different scenes keep selection order", () => {
    const views = ["空间俯视图", "右面全景", "左面全景", "背面全景", "正面全景"];
    const nodes = views.map((view, index) => node(String(index), `场景 · 球场 · ${view}`));
    const selected = new Set(nodes.map(({ id }) => id));
    expect(getMergeImageSources(nodes, selected).map(({ id }) => id)).toEqual(["4", "3", "2", "1", "0"]);
    nodes[0].title = "场景 · 教室 · 空间俯视图";
    expect(getMergeImageSources(nodes, selected).map(({ id }) => id)).toEqual(["0", "1", "2", "3", "4"]);
});

type Encoding = { width: number; height: number; quality: number };

function canvasHarness(sizeFor: (value: Encoding) => number) {
    const encodings: Encoding[] = [];
    const drawings: unknown[][] = [];
    const makeCanvas = (width = 1, height = 1) => ({
        width,
        height,
        getContext: () => ({ drawImage: (...args: unknown[]) => drawings.push(args), fillRect() {}, fillText() {} }),
        toBlob(callback: BlobCallback, type: string, quality: number) {
            const value = { width: this.width, height: this.height, quality };
            encodings.push(value);
            callback({ size: Math.round(sizeFor(value)), type } as Blob);
        },
    }) as unknown as HTMLCanvasElement;
    globalThis.document = { createElement: () => makeCanvas() } as unknown as Document;
    return { makeCanvas, encodings, drawings };
}

test("a JPEG exactly at the decimal 10 MB limit is accepted without scaling", async () => {
    const harness = canvasHarness(() => MERGED_IMAGE_MAX_BYTES);
    const result = await compressMergedCanvas(harness.makeCanvas(2000, 1000), new AbortController().signal);
    expect(result.blob.size).toBe(10_000_000);
    expect([result.width, result.height]).toEqual([2000, 1000]);
    expect(harness.encodings).toHaveLength(1);
});

test("quality search stays within the byte limit and preserves dimensions", async () => {
    const harness = canvasHarness(({ quality }) => 5_000_000 + quality * 10_000_000);
    const result = await compressMergedCanvas(harness.makeCanvas(2000, 1000), new AbortController().signal);
    expect(result.blob.size).toBeLessThanOrEqual(MERGED_IMAGE_MAX_BYTES);
    expect(result.blob.size).toBe(10_000_000);
    expect([result.width, result.height]).toEqual([2000, 1000]);
    expect(harness.drawings).toHaveLength(0);
});

test("even a one-byte overflow cannot escape the output size check", async () => {
    const harness = canvasHarness(({ quality }) => quality > 0 ? 10_000_001 : 10_000_000);
    const result = await compressMergedCanvas(harness.makeCanvas(2000, 1000), new AbortController().signal);
    expect(result.blob.size).toBe(10_000_000);
});

test("when quality alone cannot fit, the canvas scales proportionally and is checked again", async () => {
    const harness = canvasHarness(({ width, height, quality }) => width * height * (3 + quality));
    const source = harness.makeCanvas(4000, 2000);
    const result = await compressMergedCanvas(source, new AbortController().signal);
    expect(result.blob.size).toBeLessThanOrEqual(MERGED_IMAGE_MAX_BYTES);
    expect(result.width).toBeLessThan(4000);
    expect(result.width / result.height).toBeCloseTo(2, 2);
    expect(harness.drawings.length).toBeGreaterThan(0);
    expect([source.width, source.height]).toEqual([4000, 2000]);
});

test("merge draws complete originals in the requested order and releases the temporary canvas", async () => {
    const harness = canvasHarness(() => 1000);
    const images = [node("front"), node("overhead")].map((value) => ({
        source: { id: value.id, title: value.title, url: value.metadata!.content! },
        image: { naturalWidth: 200, naturalHeight: 100 },
    })) as LoadedMergeImage[];
    const result = await mergeImages(images, { layout: "horizontal", showNames: false }, new AbortController().signal);
    expect([result.width, result.height]).toEqual([400, 100]);
    expect(harness.drawings.map((args) => args.slice(1))).toEqual([[0, 0, 200, 100], [200, 0, 200, 100]]);
    expect(harness.drawings.map((args) => args[0])).toEqual(images.map(({ image }) => image));
});

test("abort during encoding rejects instead of exposing a stale result", async () => {
    const controller = new AbortController();
    const harness = canvasHarness(() => {
        controller.abort();
        return 1000;
    });
    await expect(compressMergedCanvas(harness.makeCanvas(2000, 1000), controller.signal)).rejects.toThrow();
    expect(harness.encodings).toHaveLength(1);
});

test("an encoder failure is reported rather than returning an empty image", async () => {
    const harness = canvasHarness(() => 0);
    await expect(compressMergedCanvas(harness.makeCanvas(2000, 1000), new AbortController().signal)).rejects.toThrow();
});
