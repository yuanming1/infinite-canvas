import { afterAll, afterEach, expect, test } from "bun:test";
import type { CanvasNodeData } from "../src/types/canvas";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});
const descriptions = await import("../src/lib/canvas/canvas-image-description");
const { defaultConfig } = await import("../src/stores/use-config-store");
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const mergedNode: CanvasNodeData = {
    id: "merged-regression",
    type: "image",
    title: "合并图片 · 5 张",
    position: { x: 0, y: 0 },
    width: 300,
    height: 200,
    metadata: {
        content: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        storageKey: "image:merged-regression",
        status: "success",
    },
};

function config(model: string) {
    return { ...defaultConfig, channels: [], baseUrl: "https://merge-description.invalid", apiKey: "regression-test", model };
}

test("a freshly saved merge without a prompt sends the actual image to the vision model", async () => {
    const sent: Array<{ url: string; body: any }> = [];
    globalThis.fetch = (async (input, init) => {
        const url = String(input);
        if (url.startsWith("data:")) return originalFetch(input, init);
        sent.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ description: "球场五视图，包含四面全景和俯视布局。", tags: ["球场", "五视图"] }) } }] }), { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    expect(typeof descriptions.generateCanvasImageDescriptionForNode).toBe("function");
    const result = await descriptions.generateCanvasImageDescriptionForNode(config("merge-vision-success"), mergedNode, new AbortController().signal);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://merge-description.invalid/v1/chat/completions");
    expect(sent[0].body.model).toBe("merge-vision-success");
    expect(sent[0].body.messages.at(-1).content).toContainEqual({ type: "image_url", image_url: { url: mergedNode.metadata!.content } });
    expect(result).toEqual({ description: "球场五视图，包含四面全景和俯视布局。", tags: ["球场", "五视图"], source: "image:merged-regression|prompt-v1:none" });
});

test("a failed merge description exposes the provider error rather than reporting completion", async () => {
    globalThis.fetch = (async (input, init) => String(input).startsWith("data:")
        ? originalFetch(input, init)
        : new Response(JSON.stringify({ error: { message: "vision provider unavailable" } }), { status: 503, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    expect(typeof descriptions.generateCanvasImageDescriptionForNode).toBe("function");
    await expect(descriptions.generateCanvasImageDescriptionForNode(config("merge-vision-failed"), mergedNode, new AbortController().signal)).rejects.toThrow("vision provider unavailable");
});

test("canceling a merge save before description starts sends no model request", async () => {
    let requests = 0;
    globalThis.fetch = (async () => { requests += 1; throw new Error("should not request"); }) as typeof fetch;
    const controller = new AbortController();
    controller.abort();
    expect(typeof descriptions.generateCanvasImageDescriptionForNode).toBe("function");
    await expect(descriptions.generateCanvasImageDescriptionForNode(config("merge-vision-canceled"), mergedNode, controller.signal)).rejects.toThrow();
    expect(requests).toBe(0);
});

test("a new merge of the same pixels requests its own description instead of inheriting a deleted node's cached result", async () => {
    let requests = 0;
    globalThis.fetch = (async (input, init) => {
        if (String(input).startsWith("data:")) return originalFetch(input, init);
        requests += 1;
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ description: `独立识别结果 ${requests}`, tags: [] }) } }] }));
    }) as typeof fetch;
    const first = await descriptions.generateCanvasImageDescriptionForNode(config("same-pixels-new-node"), mergedNode, new AbortController().signal);
    const second = await descriptions.generateCanvasImageDescriptionForNode(config("same-pixels-new-node"), { ...mergedNode, id: "new-merge" }, new AbortController().signal);
    expect(first.description).toBe("独立识别结果 1");
    expect(second.description).toBe("独立识别结果 2");
    expect(requests).toBe(2);
});

test("deleting a node aborts its description and rejects late results even if the provider ignores abort", async () => {
    let complete: (() => void) | undefined;
    let requestedSignal: AbortSignal | undefined;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    globalThis.fetch = (async (input, init) => {
        if (String(input).startsWith("data:")) return originalFetch(input, init);
        requestedSignal = init?.signal as AbortSignal;
        started();
        return new Promise<Response>((resolve) => {
            complete = () => resolve(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ description: "不应保存的过期结果", tags: [] }) } }] })));
        });
    }) as typeof fetch;
    expect(typeof descriptions.forgetCanvasImageDescriptions).toBe("function");
    const request = descriptions.generateCanvasImageDescriptionForNode(config("delete-in-flight"), mergedNode, new AbortController().signal);
    const outcome = request.then(() => null, (error) => error);
    await ready;
    descriptions.forgetCanvasImageDescriptions(new Set([mergedNode.id]));
    expect(requestedSignal?.aborted).toBe(true);
    complete!();
    expect(await outcome).toBeInstanceOf(Error);
});

test("a current description stays on its existing node without making another request", async () => {
    let requests = 0;
    globalThis.fetch = (async () => { requests += 1; throw new Error("should use node metadata"); }) as typeof fetch;
    const cached = { ...mergedNode, metadata: { ...mergedNode.metadata, imageDescription: "本节点已保存的描述", imageDescriptionTags: ["球场"], imageDescriptionSource: "image:merged-regression|prompt-v1:none" } };
    const result = await descriptions.generateCanvasImageDescriptionForNode(config("node-owned-description"), cached, new AbortController().signal);
    expect(result.description).toBe("本节点已保存的描述");
    expect(requests).toBe(0);
});
