import { afterAll, expect, test } from "bun:test";
import { applyCanvasConfigAutoReferences, buildCanvasAutoReferencePrompt, expandCanvasSceneReferenceMatches, insertConfigAutoReferenceMarkers, parseCanvasAutoReferenceMatches, parseCanvasReferenceList, parseCanvasReferenceListBindings, prefilterAutoReferenceCandidates, removeCanvasConfigReferences, removeDeletedCanvasConfigReferenceRows, stripCanvasAutoReferenceMarkers } from "../src/lib/canvas/canvas-auto-reference";
import { getCanvasConfigReferenceLabels, parseCanvasConfigReferenceTokens } from "../src/lib/canvas/canvas-config-references";
import { withCanvasSceneViewDescription, withCanvasSceneViewMetadata } from "../src/lib/canvas/canvas-scene-reference";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "zh-CN" } });
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});
const { buildNodeGenerationContext, buildNodeGenerationInputs, resolveComposerGenerationInputs } = await import("../src/components/canvas/canvas-node-generation");

function image(id: string): CanvasNodeData {
    return { id, type: CanvasNodeType.Image, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: `data:image/png;base64,${id}` } };
}

function generate(content: string, images: CanvasNodeData[]) {
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: content, autoReferences: images.map(({ id }) => id) } };
    return buildNodeGenerationContext(config.id, [config, ...images], [], content);
}

test("composer candidates exclude automatic bindings removed from the prompt and still allow manual reconnection", () => {
    const config: CanvasNodeData = { ...image("canvas-node-0062"), type: CanvasNodeType.Config, metadata: { composerContent: "@\n【镜头1】正文", autoReferences: ["canvas-node-0015"], autoReferenceLabels: { "canvas-node-0015": "图片2" }, autoReferenceMarkers: ["@[node:canvas-node-0015]"] } };
    const nodes = [config, image("canvas-node-0015")];
    expect(buildNodeGenerationInputs(config.id, nodes, [])).toEqual([]);
    const { applyNodeConfigPatch } = require("../src/lib/canvas/canvas-node-factory");
    const cleaned = applyNodeConfigPatch(config, { composerContent: config.metadata!.composerContent });
    expect(cleaned.metadata.autoReferences).toEqual([]);
    expect(cleaned.metadata.autoReferenceLabels).toEqual({});
    expect(cleaned.metadata.autoReferenceMarkers).toEqual([]);
    expect(cleaned.metadata.composerContent).toBe(config.metadata!.composerContent);
    const connection = { id: "manual", fromNodeId: "canvas-node-0015", toNodeId: config.id };
    const inputs = buildNodeGenerationInputs(config.id, [cleaned, nodes[1]], [connection]);
    expect(inputs.map(({ nodeId }) => nodeId)).toEqual(["canvas-node-0015"]);
    expect(resolveComposerGenerationInputs(inputs, cleaned.metadata.composerContent).map(({ nodeId }) => nodeId)).toEqual(["canvas-node-0015"]);
    expect(buildNodeGenerationInputs(config.id, [cleaned, nodes[1]], [])).toEqual([]);
});

test("disconnecting an input removes its legend, repeated aliases and automatic bindings while keeping other references", () => {
    const content = "@[图片1] = @[node:coach] 教练身份\n@[图片2] = @[node:field] 球场空间\n\n角色参考@[图片1]和@图片1，环境参考@[图片2]。";
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: content, autoReferences: ["coach", "field"], autoReferenceLabels: getCanvasConfigReferenceLabels(content), autoReferenceMarkers: ["@[node:coach]", "@[node:field]"] } };
    const updated = removeCanvasConfigReferences(config, ["coach"]);
    expect(updated.metadata?.composerContent).toBe("@[图片2] = @[node:field] 球场空间\n\n角色参考和，环境参考@[图片2]。");
    expect(updated.metadata?.autoReferences).toEqual(["field"]);
    expect(updated.metadata?.autoReferenceLabels).toEqual({ field: "图片2" });
    expect(updated.metadata?.autoReferenceMarkers).toEqual(["@[node:field]"]);
    const context = buildNodeGenerationContext(updated.id, [updated, image("coach"), image("field")], [], updated.metadata!.composerContent!);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["field"]);
});

test("an emptied composer includes explicit connections but excludes stale automatic inputs", () => {
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: "", autoReferences: ["coach"] } };
    const context = buildNodeGenerationContext(config.id, [config, image("coach"), image("field")], [{ id: "connection", fromNodeId: "field", toNodeId: config.id }], "");
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["field"]);
    expect(context.imageCount).toBe(1);
    expect(resolveComposerGenerationInputs(buildNodeGenerationInputs(config.id, [config, image("coach"), image("field")], []), "")).toEqual([]);
});

test("removing the last own automatic image needs no connection and preserves the shot prose", () => {
    const content = "@[图片2] = @[node:canvas-node-0012] 社区球场空间俯视图，用于核对南侧边线、草地、围栏及摄影机与两位人物的相对空间位置，不作为电影画面构图。\n\n65mm视角，中浅景深。";
    const config: CanvasNodeData = { ...image("canvas-node-0056"), type: CanvasNodeType.Config, metadata: { composerContent: content, autoReferences: ["canvas-node-0012"], autoReferenceLabels: { "canvas-node-0012": "图片2" }, autoReferenceMarkers: ["@[node:canvas-node-0012]"] } };
    const updated = removeCanvasConfigReferences(config, ["canvas-node-0012"]);
    expect(updated.metadata?.composerContent).toBe("\n65mm视角，中浅景深。");
    expect(updated.metadata?.autoReferences).toEqual([]);
    expect(updated.metadata?.autoReferenceLabels).toEqual({});
    expect(updated.metadata?.autoReferenceMarkers).toEqual([]);
    const context = buildNodeGenerationContext(updated.id, [updated, image("canvas-node-0012")], [], updated.metadata!.composerContent!);
    expect(context.imageCount).toBe(0);
});

test("a config with unavailable storyboard frames still sends its full body for asset matching", () => {
    // The declarations and opening body are copied from the affected canvas-node-0049.
    const content = "@[图片1] = 分镜图 #1\n@[图片2] = 分镜图 #2\n\n【人物关系与构图逻辑】\n林奇站在南侧边线北侧，面朝西北；丹尼站在北侧回弹挡板南侧，面朝北；玛格丽特站在南侧边线北侧靠东、林奇东侧，面朝西北；其余座位空着，没有其他人。\n（构图参考 @图片1）\n（构图参考 @图片2）";
    const candidates = 'image=1; title="角色设定图 · 林奇"; description="1983年伦敦亚洲男性基层足球教练角色设定"; tags=["亚洲男性足球教练"]';
    const slots = parseCanvasReferenceList(content);
    const prompt = buildCanvasAutoReferencePrompt(content, candidates, slots);
    expect(prompt).toContain(`<target_text>\n\n${content}\n\n</target_text>`);
    expect(prompt).toContain(candidates);
    expect(prompt).toContain('slot=1; description="分镜图 #1"');
    const answer = '<escape>{"bindings":[],"matches":[{"image":1,"quotes":["林奇站在南侧边线北侧"],"description":"林奇角色设定图，固定教练面孔与服装"}]}</escape>';
    expect(parseCanvasReferenceListBindings(answer, slots, new Set(["1"]), "invalid")).toEqual([]);
    const matches = parseCanvasAutoReferenceMatches(answer, content, new Set(["1"]), "invalid").map((match) => ({ ...match, imageId: "coach", title: "角色设定图 · 林奇" }));
    const inserted = applyCanvasConfigAutoReferences(content, matches);
    expect(inserted.content).toContain("@[图片1] = 分镜图 #1\n@[图片2] = 分镜图 #2\n@[图片3] = @[node:coach] 林奇角色设定图，固定教练面孔与服装");
    expect(getCanvasConfigReferenceLabels(inserted.content)).toEqual({ coach: "图片3" });
    expect(() => generate(inserted.content, [image("coach")])).toThrow("尚未绑定可用图片");
    const reapplied = applyCanvasConfigAutoReferences(inserted.content, [{ ...matches[0], slot: 3 }], { imageIds: ["coach"], labels: { coach: "图片3" }, markers: inserted.markers });
    expect(reapplied.content).toBe(inserted.content);
    const cleared = applyCanvasConfigAutoReferences(inserted.content, [], { imageIds: ["coach"], labels: { coach: "图片3" }, markers: inserted.markers });
    expect(cleared.content).toBe(content);
});

test("bare imported image aliases use the same bindings as bracketed aliases when image order changes", () => {
    const content = "@[图片1] = @[node:frame] 分镜图 #1\n@[图片2] = @[node:coach] 林奇\n\n（构图参考 @图片1），人物参考 @图片2 和 @[图片2]。";
    const context = generate(content, [image("coach"), image("frame")]);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["frame", "coach"]);
    expect(context.prompt).toContain("（构图参考 图片1），人物参考 图片2 和 图片2。");
    const tokens = parseCanvasConfigReferenceTokens(content);
    expect(tokens.filter((token) => token.type === "reference").map((token) => token.nodeId)).toEqual(["frame", "coach", "frame", "coach", "coach"]);
    expect(tokens.map((token) => token.value).join("")).toBe(content);
    expect(() => generate("@[图片1] = 分镜图 #1\n\n（构图参考 @图片1）", [])).toThrow("尚未绑定可用图片");
});

test("numbered reference lists keep each declared image attached to its own description and request position", () => {
    const descriptions = ["新版F01-04成片尾帧", "社区球场空间俯视图", "林奇角色设定图", "丹尼角色设定图", "训练用旧足球多视角设定图", "社区球场正面全景，北侧边界", "社区球场正面全景，西侧边界"];
    const content = descriptions.map((text, index) => `@[图片${index + 1}] = （${text}）`).join("\n");
    const candidates = ["coach", "ball", "west", "end-frame", "boy", "north", "overhead"].map(image);
    const slots = parseCanvasReferenceList(content);
    const bindings = parseCanvasReferenceListBindings('{"bindings":[{"slot":5,"image":2},{"slot":1,"image":4},{"slot":7,"image":3},{"slot":3,"image":1},{"slot":2,"image":7},{"slot":6,"image":6},{"slot":4,"image":5}]}', slots, new Set(candidates.map((_, index) => String(index + 1))), "invalid");
    const matches = bindings.map(({ slot, image: number }) => ({ imageId: candidates[Number(number) - 1].id, quotes: [slots.find((item) => item.slot === slot)!.text], slot }));
    const inserted = insertConfigAutoReferenceMarkers(content, matches);
    const expectedIds = ["end-frame", "overhead", "coach", "boy", "ball", "north", "west"];
    expectedIds.forEach((id, index) => expect(inserted.content.split("\n")[index]).toBe(`@[图片${index + 1}] = @[node:${id}] （${descriptions[index]}）`));
    const context = generate(inserted.content, candidates);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(expectedIds);
    expectedIds.forEach((_, index) => expect(context.prompt).toContain(`@[图片${index + 1}] = 图片${index + 1} （${descriptions[index]}）`));
});

test("invalid and duplicate bindings cannot assign one image to multiple slots", () => {
    const slots = parseCanvasReferenceList("@[图片1] = 教练\n@[图片2] = 足球");
    const answer = '{"bindings":[null,{"slot":99,"image":1},{"slot":1,"image":99},{"slot":1,"image":1},{"slot":1,"image":2},{"slot":2,"image":1},{"slot":"2","image":"2"}]}';
    expect(parseCanvasReferenceListBindings(answer, slots, new Set(["1", "2"]), "invalid")).toEqual([{ slot: 1, image: "1" }, { slot: 2, image: "2" }]);
    expect(() => parseCanvasReferenceListBindings("null", slots, new Set(), "invalid")).toThrow("invalid");
});

test("reapplying list matches preserves manual chips and inserts repeated descriptions into their declared rows", () => {
    const content = "@[图片1] = @[node:manual] （球场）\n@[图片2] = （球场）\n@[图片3] = （球场）";
    const matches = [{ imageId: "automatic", quotes: ["球场"], slot: 2 }];
    const inserted = insertConfigAutoReferenceMarkers(content, [{ imageId: "replacement", quotes: ["球场"], slot: 1 }, ...matches]);
    expect(inserted.content).toBe("@[图片1] = @[node:manual] （球场）\n@[图片2] = @[node:automatic] （球场）\n@[图片3] = （球场）");
    const reapplied = insertConfigAutoReferenceMarkers(stripCanvasAutoReferenceMarkers(inserted.content, inserted.markers), matches);
    expect(reapplied.content.match(/@\[node:automatic\]/g)).toHaveLength(1);
    expect(reapplied.content).toContain("@[node:manual]");
    expect(insertConfigAutoReferenceMarkers(content, [{ imageId: "unbound", quotes: ["球场"] }]).content).toBe(content);
});

test("declared aliases follow their bound images when other references appear earlier", () => {
    const content = "先用 @[node:extra]\n@[图片1] = @[node:coach] （教练）\n@[图片2] = @[node:ball] （足球）\n让 @[图片1] 手持 @[图片2]";
    const context = generate(content, [image("ball"), image("coach"), image("extra")]);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["extra", "coach", "ball"]);
    expect(context.prompt).toContain("@[图片2] = 图片2 （教练）");
    expect(context.prompt).toContain("@[图片3] = 图片3 （足球）");
    expect(context.prompt).toContain("让 图片2 手持 图片3");
});

test("ordinary config prose receives a fixed numbered legend with thumbnail and purpose", () => {
    expect(insertConfigAutoReferenceMarkers("教练拿着足球", [{ imageId: "ball", quotes: ["足球"], description: "训练用旧足球，统一球的外观与材质" }]).content).toBe("@[图片1] = @[node:ball] 训练用旧足球，统一球的外观与材质\n\n教练拿着足球");
});

test("reference bar and sent images share chip order followed by connected images, excluding stale automatic bindings", () => {
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: "@[node:tail] @[node:ball] @[node:coach]", autoReferences: ["coach", "unused", "tail"] } };
    const images = ["coach", "unused", "tail", "ball", "connected"].map(image);
    const nodes = [config, ...images];
    const connections = images.filter(({ id }) => id !== "unused").map(({ id }) => ({ id, fromNodeId: id, toNodeId: config.id }));
    const inputs = buildNodeGenerationInputs(config.id, nodes, connections);
    const visibleIds = resolveComposerGenerationInputs(inputs, config.metadata!.composerContent!).map(({ nodeId }) => nodeId);
    const context = buildNodeGenerationContext(config.id, nodes, connections, config.metadata!.composerContent!);
    expect(visibleIds).toEqual(["tail", "ball", "coach", "connected"]);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(visibleIds);
});

test("grouped text references and automatic image dependencies share one visible and sent order", () => {
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: "@[node:group]，再看@[node:ball]" } };
    const text: CanvasNodeData = { ...image("text"), type: CanvasNodeType.Text, metadata: { content: "教练参考@[图片1]", groupId: "group", autoReferences: ["coach"], autoReferenceLabels: { coach: "图片1" } } };
    const group: CanvasNodeData = { ...image("group"), type: CanvasNodeType.Group };
    const groupedBall = { ...image("ball"), metadata: { ...image("ball").metadata, groupId: "group" } };
    const nodes = [config, group, text, groupedBall, image("coach")];
    const connections = [{ id: "group", fromNodeId: "group", toNodeId: "config" }, { id: "ball", fromNodeId: "ball", toNodeId: "config" }];
    const inputs = buildNodeGenerationInputs(config.id, nodes, connections);
    const visibleImages = resolveComposerGenerationInputs(inputs, config.metadata!.composerContent!).filter(({ type }) => type === "image").map(({ nodeId }) => nodeId);
    const context = buildNodeGenerationContext(config.id, nodes, connections, config.metadata!.composerContent!);
    expect(visibleImages).toEqual(["coach", "ball"]);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(visibleImages);
    expect(context.prompt).toContain("教练参考@[图片1]");
    expect(context.textCount).toBe(1);
});

const sceneViews = ["正面全景", "背面全景", "左面全景", "右面全景", "空间俯视图"];
const sceneCandidates = sceneViews.map((view, index) => ({ nodeId: `field-${index}`, title: `场景 · 社区球场 · ${view}`, description: "相同的球场描述", tags: [] as string[] }));

test("one scene match includes all five complementary views without pulling in another scene", () => {
    const candidates = [...sceneCandidates, { ...sceneCandidates[0], nodeId: "other-scene", title: "场景 · 廉价公寓 · 正面全景" }];
    const matches = expandCanvasSceneReferenceMatches([{ imageId: "field-4", quotes: ["社区球场空间俯视图"] }], candidates);
    expect(matches.map(({ imageId }) => imageId)).toEqual(["field-4", "field-0", "field-1", "field-2", "field-3"]);
    expect(new Set(matches.map(({ imageId }) => imageId)).size).toBe(5);
});

test("prefilter retains the whole scene when only one view's description matches", () => {
    const candidates = sceneCandidates.map((candidate, index) => ({ ...candidate, description: index === 0 ? "XYZ" : "相同的球场描述" }));
    expect([...prefilterAutoReferenceCandidates("XYZ", candidates)]).toEqual(sceneCandidates.map(({ nodeId }) => nodeId));
});

test("extra scene views receive individual list numbers and all reach generation", () => {
    const content = "@[图片1] = （尾帧）\n@[图片2] = （社区球场空间俯视图）\n\n人物关系不变。";
    const initial = [{ imageId: "tail", quotes: ["尾帧"], slot: 1 }, { imageId: "field-4", quotes: ["社区球场空间俯视图"], slot: 2 }];
    const matches = expandCanvasSceneReferenceMatches(initial, sceneCandidates);
    const inserted = insertConfigAutoReferenceMarkers(content, matches);
    const slots = parseCanvasReferenceList(inserted.content);
    expect(slots.map(({ slot }) => slot)).toEqual([1, 2, 3, 4, 5, 6]);
    sceneViews.slice(0, 4).forEach((view, index) => expect(slots[index + 2].text).toContain(view));
    const context = generate(inserted.content, [image("tail"), ...sceneCandidates.map(({ nodeId }) => image(nodeId))]);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["tail", "field-4", "field-0", "field-1", "field-2", "field-3"]);
    expect(context.prompt).toContain("@[图片2] = 图片2 （社区球场空间俯视图）");
    expect(inserted.content.endsWith("\n\n人物关系不变。")).toBe(true);
});

test("manual scene chips seed missing views and remain manual", () => {
    const manual = new Set(["field-4"]);
    const matches = expandCanvasSceneReferenceMatches([], sceneCandidates, manual);
    expect(matches.map(({ imageId }) => imageId)).toEqual(["field-0", "field-1", "field-2", "field-3"]);
    const inserted = insertConfigAutoReferenceMarkers("@[图片1] = @[node:field-4] （球场俯视图）", matches);
    expect(inserted.content).toContain("@[图片1] = @[node:field-4] （球场俯视图）");
    expect(inserted.markers).not.toContain("@[node:field-4]");
    expect(generate(inserted.content, sceneCandidates.map(({ nodeId }) => image(nodeId))).imageCount).toBe(5);
});

test("expanding a scene fills its existing declared view slots before adding new numbers", () => {
    const content = sceneCandidates.map(({ title }, index) => `@[图片${index + 1}] = （${title}）`).join("\n");
    const slots = parseCanvasReferenceList(content);
    const matches = expandCanvasSceneReferenceMatches([{ imageId: "field-4", quotes: [slots[4].text], slot: 5 }], sceneCandidates, new Set(), slots);
    const inserted = insertConfigAutoReferenceMarkers(content, matches);
    expect(parseCanvasReferenceList(inserted.content)).toHaveLength(5);
    sceneCandidates.forEach(({ nodeId }, index) => expect(inserted.content.split("\n")[index]).toContain(`@[图片${index + 1}] = @[node:${nodeId}]`));
    expect(generate(inserted.content, sceneCandidates.map(({ nodeId }) => image(nodeId))).referenceImages.map(({ id }) => id)).toEqual(sceneCandidates.map(({ nodeId }) => nodeId));
});

test("scene descriptions and tags retain each view, including cached and grouped images, without repeated changes", () => {
    for (const [index, candidate] of sceneCandidates.entries()) {
        const node: CanvasNodeData = { ...image(candidate.nodeId), title: candidate.title, metadata: { imageDescription: "伦敦社区球场", imageDescriptionTags: ["足球场"], imageDescriptionSource: "unchanged-source" } };
        const enriched = withCanvasSceneViewMetadata(node);
        expect(enriched.metadata?.imageDescription).toContain(sceneViews[index]);
        expect(enriched.metadata?.imageDescriptionTags).toContain(sceneViews[index]);
        expect(enriched.metadata?.imageDescriptionTags).toContain("社区球场");
        expect(enriched.metadata?.imageDescriptionSource).toBe("unchanged-source");
        expect(withCanvasSceneViewMetadata(enriched)).toBe(enriched);
    }
    const source = { description: "教练角色", tags: ["教练"] };
    expect(withCanvasSceneViewDescription("角色设定图 · 林奇", source)).toBe(source);
    const group: CanvasNodeData = { ...image("grouped-scene"), title: sceneCandidates[0].title, metadata: { images: [{ id: "one", status: "success", content: "image", naturalWidth: 100, naturalHeight: 100, bytes: 1, mimeType: "image/png", imageDescription: "球场", imageDescriptionTags: [] }] } };
    const enriched = withCanvasSceneViewMetadata(group);
    expect(enriched.metadata?.images?.[0].imageDescriptionTags).toContain("正面全景");
    expect(withCanvasSceneViewMetadata(enriched)).toBe(enriched);
});

test("numbered inline aliases resolve to image tokens while declaration labels stay readable", () => {
    const content = "@[图片1] = @[node:tail] 新版尾帧\n@[图片2] = @[node:field] 社区球场空间俯视图，场地方向与相对位置\n\n第0秒状态以@[图片1]为准，空间参考@[图片2]，再核对@[图片1]。";
    const tokens = parseCanvasConfigReferenceTokens(content);
    expect(tokens.filter((token) => token.type === "reference").map((token) => token.nodeId)).toEqual(["tail", "field", "tail", "field", "tail"]);
    expect(tokens.map((token) => token.value).join("")).toBe(content);
    expect(tokens[0]).toEqual({ type: "label", value: "@[图片1]", label: "图片1" });
    const context = generate(content, [image("field"), image("tail")]);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["tail", "field"]);
    expect(context.prompt).toContain("第0秒状态以图片1为准，空间参考图片2，再核对图片1。");
});

test("saved alias bindings survive deleting the declaration list and changing input order", () => {
    const saved = { tail: "图片1", overhead: "图片2", coach: "图片3" };
    const content = "第0秒以@[图片1]为准，教练外观参考@[图片3]，空间参考@[图片2]。";
    const config: CanvasNodeData = { ...image("config"), type: CanvasNodeType.Config, metadata: { composerContent: content, autoReferences: ["overhead", "coach", "tail"], autoReferenceLabels: saved } };
    const nodes = [config, image("coach"), image("tail"), image("overhead")];
    expect(parseCanvasConfigReferenceTokens(content, saved).filter((token) => token.type === "reference").map((token) => token.nodeId)).toEqual(["tail", "coach", "overhead"]);
    const context = buildNodeGenerationContext(config.id, nodes, [], content);
    expect(context.referenceImages.map(({ id }) => id)).toEqual(["tail", "coach", "overhead"]);
    expect(context.prompt).toBe("第0秒以图片1为准，教练外观参考图片2，空间参考图片3。");
    expect(parseCanvasConfigReferenceTokens("未知引用@[图片9]", saved)).toEqual([{ type: "text", value: "未知引用@[图片9]" }]);
});

test("AI candidate numbers and original aliases remain independent when creating the reference legend", () => {
    const content = "第0秒状态以@[图片1]新版尾帧为准，空间参考@[图片2]球场俯视图。";
    const parsed = parseCanvasAutoReferenceMatches('{"matches":[{"image":2,"quotes":["新版尾帧"],"description":"新版尾帧，锁定第0秒人物状态","slot":1},{"image":1,"quotes":["球场俯视图"],"description":"社区球场空间俯视图，场地方向、入口、挡板和球路相对位置","slot":2}]}', content, new Set(["1", "2"]), "invalid");
    const candidates = ["overhead", "tail"];
    const inserted = insertConfigAutoReferenceMarkers(content, parsed.map((match) => ({ ...match, imageId: candidates[Number(match.imageId) - 1] })));
    expect(inserted.content.startsWith("@[图片1] = @[node:tail] 新版尾帧，锁定第0秒人物状态\n@[图片2] = @[node:overhead] 社区球场空间俯视图，场地方向、入口、挡板和球路相对位置\n\n")).toBe(true);
    expect(getCanvasConfigReferenceLabels(inserted.content)).toEqual({ tail: "图片1", overhead: "图片2" });
    expect(generate(inserted.content, [image("overhead"), image("tail")]).prompt).toContain("第0秒状态以图片1新版尾帧为准，空间参考图片2球场俯视图。");
});

test("reanalysis replaces automatic legend chips and clearing keeps manual bindings without resurrecting removed images", () => {
    const original = "@[图片1] = @[node:tail] 新版尾帧\n@[图片2] = @[node:manual] 手动场景参考\n\n第0秒以@[图片1]为准，场景参考@[图片2]。";
    const source = stripCanvasAutoReferenceMarkers(original, ["@[node:tail]"]);
    const reapplied = insertConfigAutoReferenceMarkers(source, [{ imageId: "tail", quotes: ["新版尾帧"], slot: 1 }]);
    expect(reapplied.content.match(/@\[node:tail\]/g)).toHaveLength(1);
    expect(parseCanvasReferenceList(reapplied.content)).toHaveLength(2);
    const cleared = insertConfigAutoReferenceMarkers(source, []);
    expect(getCanvasConfigReferenceLabels(cleared.content)).toEqual({ manual: "图片2" });
    expect(() => generate(cleared.content, [image("tail"), image("manual")])).toThrow("尚未绑定可用图片");
    const withoutRemovedAlias = cleared.content.replace("第0秒以@[图片1]为准，", "");
    expect(generate(withoutRemovedAlias, [image("tail"), image("manual")]).referenceImages.map(({ id }) => id)).toEqual(["manual"]);
});

test("a blank declared row cannot consume the next numbered declaration", () => {
    const slots = parseCanvasReferenceList("@[图片1] = \n@[图片2] = 球场俯视图");
    expect(slots.map(({ slot, text }) => ({ slot, text }))).toEqual([{ slot: 1, text: "" }, { slot: 2, text: "球场俯视图" }]);
});

test("deselecting an automatic image removes its whole reference row, preserves other numbers and manual rows", () => {
    const content = "@[图片1] = @[node:tail] 新版尾帧\n@[图片2] = @[node:letter] 道具 · 房东的催缴信 · 多视角设定图，纯白背景下的手写租金催缴信及配套白色信封。\n@[图片3] = @[node:coach] 林奇角色图\n@[图片4] = @[node:manual] 手动场景图\n\n第0秒状态以@[图片1]为准。";
    const previous = { imageIds: ["tail", "letter", "coach"], labels: getCanvasConfigReferenceLabels(content), markers: ["@[node:tail]", "@[node:letter]", "@[node:coach]"] };
    const matches = [{ imageId: "tail", quotes: ["新版尾帧"], slot: 1 }, { imageId: "coach", quotes: ["林奇角色图"], slot: 3 }];
    const inserted = applyCanvasConfigAutoReferences(content, matches, previous);
    expect(inserted.content).not.toContain("催缴信");
    expect(inserted.content).not.toContain("@[图片2]");
    expect(inserted.content).toContain("@[图片3] = @[node:coach]");
    expect(inserted.content).toContain("@[图片4] = @[node:manual] 手动场景图");
    expect(inserted.content.endsWith("\n\n第0秒状态以@[图片1]为准。")).toBe(true);
    const reapplied = applyCanvasConfigAutoReferences(inserted.content, matches, { imageIds: ["tail", "coach"], labels: getCanvasConfigReferenceLabels(inserted.content), markers: inserted.markers });
    expect(reapplied.content).toBe(inserted.content);
    expect(generate(inserted.content, [image("tail"), image("letter"), image("coach"), image("manual")]).referenceImages.map(({ id }) => id)).toEqual(["tail", "coach", "manual"]);
});

test("clearing removes complete automatic rows and keeps both manual descriptions and original prose", () => {
    const content = "@[图片1] = @[node:auto] 自动图片用途说明\r\n@[图片2] = @[node:manual] 手动图片用途说明\r\n\r\n原始正文。";
    const result = applyCanvasConfigAutoReferences(content, [], { imageIds: ["auto"], labels: getCanvasConfigReferenceLabels(content), markers: ["@[node:auto]"] });
    expect(result.content).toBe("@[图片2] = @[node:manual] 手动图片用途说明\r\n\r\n原始正文。");
    expect(result.markers).toEqual([]);
});

test("replacing the image in an existing slot preserves that row and its purpose", () => {
    const content = "@[图片1] = @[node:old-tail] 新版尾帧，锁定开场状态\n\n以@[图片1]为准。";
    const result = applyCanvasConfigAutoReferences(content, [{ imageId: "new-tail", quotes: ["新版尾帧"], slot: 1 }], { imageIds: ["old-tail"], markers: ["@[node:old-tail]"] });
    expect(result.content).toBe("@[图片1] = @[node:new-tail] 新版尾帧，锁定开场状态\n\n以@[图片1]为准。");
});

test("deleting a legend thumbnail in the editor removes its description but deleting an inline thumbnail does not remove the row", () => {
    const content = "@[图片1] = @[node:tail] 尾帧\n@[图片2] = @[node:letter] 催缴信说明\n\n参考@[图片1]。";
    const deleted = removeDeletedCanvasConfigReferenceRows(content, content.replace("@[node:letter]", ""));
    expect(deleted).toBe("@[图片1] = @[node:tail] 尾帧\n\n参考@[图片1]。");
    expect(removeDeletedCanvasConfigReferenceRows(content, content.replace("参考@[图片1]。", "参考。"))).toBe(content.replace("参考@[图片1]。", "参考。"));
    const replaced = content.replace("@[node:letter]", "@[node:new-letter]");
    expect(removeDeletedCanvasConfigReferenceRows(content, replaced)).toBe(replaced);
    const unbound = "@[图片1] = 用户尚未绑定的原始说明";
    expect(removeDeletedCanvasConfigReferenceRows(unbound, unbound)).toBe(unbound);
});
