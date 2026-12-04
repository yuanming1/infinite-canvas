import { afterAll, expect, test } from "bun:test";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "zh-CN" } });
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});

const { normalizeCanvasReferenceBindings, removeCanvasNodes } = await import("../src/lib/canvas/canvas-delete");
const { normalizeCanvasBatchImage, removeCanvasBatchImage } = await import("../src/lib/canvas/canvas-node-factory");

function image(id: string): CanvasNodeData {
    return { id, title: id, type: CanvasNodeType.Image, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: `blob:${id}`, imageDescription: "已删除图片的描述", storageKey: `image:${id}` } };
}

test("permanent deletion removes a node and its description from every supplied history snapshot", () => {
    const snapshot = {
        nodes: [image("deleted"), image("kept")],
        connections: [{ id: "edge", fromNodeId: "deleted", toNodeId: "kept" }],
        viewport: { x: 12, y: 34, k: 1 },
    };
    const result = removeCanvasNodes(snapshot, new Set(["deleted"]));
    expect(result.nodes.map(({ id }) => id)).toEqual(["kept"]);
    expect(result.connections).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("image:deleted");
    expect(result.viewport).toEqual(snapshot.viewport);
    expect(snapshot.nodes).toHaveLength(2);
});

test("deleted images lose config reference rows while surviving images retain their names and numbering", () => {
    const node: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: {
        composerContent: "@[图片1] = @[node:deleted] 已删除球场参考\n@[图片2] = @[node:kept] 保留参考\n正文使用 @[node:kept]",
        autoReferences: ["deleted", "kept"],
        autoReferenceLabels: { deleted: "图片1", kept: "图片2" },
    } };
    const result = removeCanvasNodes({ nodes: [image("deleted"), image("kept"), node], connections: [] }, new Set(["deleted"]));
    const config = result.nodes.find(({ id }) => id === "config")!;
    expect(config.metadata?.composerContent).not.toContain("deleted");
    expect(config.metadata?.composerContent).not.toContain("已删除球场参考");
    expect(config.metadata?.composerContent).toContain("@[node:kept]");
    expect(config.metadata?.autoReferenceLabels).toEqual({ kept: "图片2" });
});

test("deleting a group releases surviving members without deleting the member images", () => {
    const child = { ...image("child"), metadata: { ...image("child").metadata, groupId: "group" } };
    const result = removeCanvasNodes({ nodes: [{ ...image("group"), type: CanvasNodeType.Group }, child], connections: [] }, new Set(["group"]));
    expect(result.nodes.map(({ id }) => id)).toEqual(["child"]);
    expect(result.nodes[0].metadata?.groupId).toBeUndefined();
    expect(result.nodes[0].metadata?.imageDescription).toBe(child.metadata.imageDescription);
});

test("Agent undo snapshots cannot retain selection or data for permanently deleted nodes", () => {
    const before = { nodes: [image("deleted"), image("kept")], connections: [], selectedNodeIds: ["deleted", "kept"] };
    const result = removeCanvasNodes(before, new Set(["deleted"]));
    expect(result.selectedNodeIds).toEqual(["kept"]);
    expect(result.nodes.map(({ id }) => id)).toEqual(["kept"]);
});

test("deleting a batch image also clears or replaces node-level image metadata", () => {
    const first = { id: "first", status: "success" as const, content: "blob:first", storageKey: "image:first", naturalWidth: 100, naturalHeight: 80, bytes: 1, mimeType: "image/png" };
    const second = { id: "second", status: "success" as const, content: "blob:second", storageKey: "image:second", naturalWidth: 120, naturalHeight: 90, bytes: 2, mimeType: "image/png" };
    const node: CanvasNodeData = { ...image("batch"), metadata: { ...image("batch").metadata, content: first.content, storageKey: first.storageKey, images: [first, second], count: 2, primaryImageId: first.id } };

    const replaced = removeCanvasBatchImage(node, first.id);
    expect(replaced.metadata?.images?.map(({ id }) => id)).toEqual(["second"]);
    expect(replaced.metadata?.primaryImageId).toBe("second");
    expect(replaced.metadata?.content).toBe("blob:second");
    expect(replaced.metadata?.storageKey).toBe("image:second");

    const cleared = removeCanvasBatchImage(replaced, second.id);
    expect(cleared.metadata?.images).toEqual([]);
    expect(cleared.metadata?.content).toBeUndefined();
    expect(cleared.metadata?.storageKey).toBeUndefined();
    expect(cleared.metadata?.primaryImageId).toBeUndefined();
});

test("loading a persisted empty batch clears stale node-level image metadata", () => {
    const stale: CanvasNodeData = { ...image("stale"), metadata: { ...image("stale").metadata, images: [], count: 0, content: "blob:deleted", storageKey: "image:deleted", naturalWidth: 100, naturalHeight: 80 } };
    const normalized = normalizeCanvasBatchImage(stale);
    expect(normalized.metadata?.content).toBeUndefined();
    expect(normalized.metadata?.storageKey).toBeUndefined();
    expect(normalized.metadata?.naturalWidth).toBeUndefined();
    expect(normalized.metadata?.naturalHeight).toBeUndefined();
});

test("loading a project removes automatic text and config bindings to unavailable images", () => {
    const text: CanvasNodeData = { ...image("text"), type: CanvasNodeType.Text, metadata: { content: "保留 @[图片1]", autoReferences: ["deleted"], autoReferenceLabels: { deleted: "图片1" }, autoReferenceMarkers: ["@[图片1]"] } };
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: "@[图片1] = @[node:deleted] 旧图\n正文", autoReferences: ["deleted"], autoReferenceLabels: { deleted: "图片1" }, autoReferenceMarkers: ["@[node:deleted]"] } };
    const result = normalizeCanvasReferenceBindings({ nodes: [text, config, image("kept")], connections: [] });
    expect(result.nodes.find(({ id }) => id === "text")?.metadata?.autoReferences).toEqual([]);
    expect(result.nodes.find(({ id }) => id === "text")?.metadata?.content).toBe("保留");
    expect(result.nodes.find(({ id }) => id === "config")?.metadata?.autoReferences).toEqual([]);
    expect(result.nodes.find(({ id }) => id === "config")?.metadata?.composerContent).toBe("正文");
});

test("text auto-references lose only the deleted image marker while preserving prose and other references", () => {
    const text: CanvasNodeData = { ...image("text"), type: CanvasNodeType.Text, metadata: {
        content: "@[图片1] 球场正文，@[图片2] 保留人物。",
        autoReferences: ["deleted", "kept"],
        autoReferenceLabels: { deleted: "图片1", kept: "图片2" },
        autoReferenceMarkers: ["@[图片1]", "@[图片2]"],
    } };
    const result = removeCanvasNodes({ nodes: [text], connections: [] }, new Set(["deleted"]));
    expect(result.nodes[0].metadata?.content).toBe(" 球场正文，@[图片2] 保留人物。");
    expect(result.nodes[0].metadata?.autoReferences).toEqual(["kept"]);
    expect(result.nodes[0].metadata?.autoReferenceMarkers).toEqual(["@[图片2]"]);
});
