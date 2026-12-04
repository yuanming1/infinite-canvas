import type { AiTextMessage } from "@/services/api/image";
import i18n from "@/i18n";
import { buildImageReferencePromptText, imageReferenceLabel } from "@/lib/image-reference-prompt";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { getGenerationResourceNodes, getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { parseCanvasReferenceList } from "@/lib/canvas/canvas-auto-reference";
import { parseCanvasConfigReferenceTokens, resolveCanvasConfigReferenceAliases } from "@/lib/canvas/canvas-config-references";

export type NodeGenerationContext = {
    prompt: string;
    referenceImages: ReferenceImage[];
    referenceVideos: ReferenceVideo[];
    referenceAudios: ReferenceAudio[];
    textCount: number;
    imageCount: number;
    videoCount: number;
    audioCount: number;
};

type NodeGenerationResourceInput = {
    nodeId: string;
    connected?: boolean;
    type: "text" | "image" | "video" | "audio";
    title: string;
    text?: string;
    autoReferenceNodeIds?: string[];
    autoReferenceLabels?: Record<string, string>;
    image?: ReferenceImage;
    video?: ReferenceVideo;
    audio?: ReferenceAudio;
};

type NodeGenerationGroupInput = {
    nodeId: string;
    connected?: boolean;
    type: "group";
    title: string;
    children: NodeGenerationResourceInput[];
};

export type NodeGenerationInput = NodeGenerationResourceInput | NodeGenerationGroupInput;

export function buildNodeGenerationContext(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string): NodeGenerationContext {
    const inputs = buildNodeGenerationInputs(nodeId, nodes, connections);
    const sourceNode = nodes.find((node) => node.id === nodeId);
    if (sourceNode?.type === CanvasNodeType.Config && typeof sourceNode.metadata?.composerContent === "string") {
        return buildComposerGenerationContext(inputs, prompt, sourceNode.metadata?.autoReferenceLabels);
    }

    const resourceInputs = flattenGenerationInputs(inputs);
    const referenceImages = resourceInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    let textIndex = 0;
    const upstreamText = resourceInputs.flatMap((input) => (input.text ? [textBlock(generationLabel("text", textIndex++), remapTextReferenceLabels(input.text, input.nodeId, nodes, referenceImages))] : [])).join("\n\n");
    const referenceVideos = resourceInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = resourceInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    const sourcePrompt = sourceNode?.type === CanvasNodeType.Text ? remapTextReferenceLabels(prompt, sourceNode.id, nodes, referenceImages) : prompt;
    return {
        prompt: upstreamText ? `${sourcePrompt}\n\n${upstreamText}` : sourcePrompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: resourceInputs.filter((input) => input.type === "text").length,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

function remapTextReferenceLabels(text: string, nodeId: string, nodes: CanvasNodeData[], referenceImages: ReferenceImage[]) {
    const node = nodes.find((item) => item.id === nodeId);
    if (node?.type !== CanvasNodeType.Text || !referenceImages.length) return text;
    const globalLabels = new Map(referenceImages.map((image, index) => [image.id, imageReferenceLabel(index)]));
    const localLabels = new Map(Object.entries(node.metadata?.autoReferenceLabels || {}).flatMap(([imageId, localLabel]) => {
        const label = globalLabels.get(imageId);
        return label ? [[localLabel, label] as [string, string]] : [];
    }));
    return remapReferenceLabels(text, localLabels);
}

function composerInputResources(input: NodeGenerationInput, inputByNodeId: Map<string, NodeGenerationInput>) {
    return flattenGenerationInputs([input]).flatMap((resource) => [
        resource,
        ...(resource.type === "text" ? (resource.autoReferenceNodeIds || []).flatMap((id) => {
            const reference = inputByNodeId.get(id);
            return reference ? flattenGenerationInputs([reference]) : [];
        }) : []),
    ]);
}

// 正文引用优先排序，再补入手动连线；旧自动绑定只有正文仍引用时才参与。
export function resolveComposerGenerationInputs(inputs: NodeGenerationInput[], prompt: string, savedLabels: Record<string, string> = {}) {
    const inputByNodeId = new Map(inputs.map((input) => [input.nodeId, input]));
    const resources = Array.from(resolveCanvasConfigReferenceAliases(prompt, savedLabels).matchAll(/@\[node:([^\]]+)\]/g)).flatMap((match) => {
        const input = inputByNodeId.get(match[1]);
        return input ? composerInputResources(input, inputByNodeId) : [];
    });
    const connectedResources = inputs.filter((input) => input.connected).flatMap((input) => composerInputResources(input, inputByNodeId));
    return [...new Map([...resources, ...connectedResources].map((resource) => [resource.nodeId, resource])).values()];
}

function buildComposerGenerationContext(inputs: NodeGenerationInput[], content: string, savedLabels: Record<string, string> = {}): NodeGenerationContext {
    const availableIds = new Set(inputs.flatMap((input) => input.type === "group" ? [input.nodeId, ...input.children.map((child) => child.nodeId)] : [input.nodeId]));
    for (const token of parseCanvasConfigReferenceTokens(content, savedLabels)) {
        const missing = token.type === "reference" && !availableIds.has(token.nodeId) ? token.label || token.nodeId : token.type === "text" ? token.value.match(/@\[图片\d+\]|@图片\d+/)?.[0] : undefined;
        if (missing) throw new Error(i18n.t("canvas.composer.unboundReference", { label: missing }));
    }
    const prompt = resolveCanvasConfigReferenceAliases(content, savedLabels);
    const inputByNodeId = new Map(inputs.map((input) => [input.nodeId, input]));
    const selectedInputs = resolveComposerGenerationInputs(inputs, prompt);
    const labelByNodeId = new Map<string, string>();
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    for (const resource of selectedInputs) {
        labelByNodeId.set(resource.nodeId, generationLabel(resource.type, counts[resource.type]++));
    }
    let nextPrompt = prompt.replace(/@\[node:([^\]]+)\]/g, (_, nodeId: string) => {
        const input = inputByNodeId.get(nodeId);
        if (!input) return "";
        return composerInputResources(input, inputByNodeId).map((resource) => {
            const label = labelByNodeId.get(resource.nodeId);
            return resource.type === "text" ? `【${label}】` : label;
        }).join("、");
    });
    const declaredLabels = new Map<string, string>();
    for (const slot of parseCanvasReferenceList(prompt)) {
        const nodeId = prompt.slice(slot.insertAt, slot.lineEnd).match(/@\[node:([^\]]+)\]/)?.[1];
        const label = nodeId ? labelByNodeId.get(nodeId) : undefined;
        if (label) declaredLabels.set(`图片${slot.slot}`, label);
    }
    nextPrompt = remapReferenceLabels(nextPrompt, declaredLabels);
    const textBlocks = selectedInputs.filter((resource) => resource.type === "text").map((resource) => {
        const localLabels = new Map(Object.entries(resource.autoReferenceLabels || {}).flatMap(([imageId, localLabel]) => {
            const globalLabel = labelByNodeId.get(imageId);
            return globalLabel ? [[localLabel, globalLabel] as [string, string]] : [];
        }));
        return textBlock(labelByNodeId.get(resource.nodeId)!, remapReferenceLabels(resource.text || "", localLabels));
    });
    if (textBlocks.length) nextPrompt = `${nextPrompt.trim()}\n\n${textBlocks.join("\n\n")}`;
    const referenceImages = selectedInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = selectedInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = selectedInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    return {
        prompt: nextPrompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: counts.text,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

export function buildNodeGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): NodeGenerationInput[] {
    const connectedIds = new Set(connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId));
    const inputs = getGenerationResourceNodes(nodeId, nodes, connections).flatMap((node): NodeGenerationInput[] => {
        if (node.type === CanvasNodeType.Group) {
            const children = getGroupResourceNodes(node.id, nodes).flatMap(readNodeGenerationResource);
            return children.length ? [{ nodeId: node.id, type: "group", title: node.title, children }] : [];
        }
        return readNodeGenerationResource(node);
    });
    return orderConfigInputsByComposerContent(nodes.find((node) => node.id === nodeId), inputs.map((input) => ({ ...input, connected: connectedIds.has(input.nodeId) })));
}

// 配置节点的资源编号以芯片在正文中首次出现的顺序为准，与生成时的【图片N】标签一致；
// 正文未提及芯片的输入保持原顺序排在后面，保证编号稳定。
function orderConfigInputsByComposerContent(sourceNode: CanvasNodeData | undefined, inputs: NodeGenerationInput[]) {
    if (sourceNode?.type !== CanvasNodeType.Config || !sourceNode.metadata?.composerContent) return inputs;
    const order = new Map<string, number>();
    for (const match of sourceNode.metadata.composerContent.matchAll(/@\[node:([^\]]+)\]/g)) {
        if (!order.has(match[1])) order.set(match[1], order.size);
    }
    if (!order.size) return inputs;
    return [...inputs].sort((a, b) => (order.get(a.nodeId) ?? order.size) - (order.get(b.nodeId) ?? order.size));
}

function flattenGenerationInputs(inputs: NodeGenerationInput[]) {
    const resources = inputs.flatMap((input) => (input.type === "group" ? input.children : [input]));
    return [...new Map(resources.map((input) => [input.nodeId, input])).values()];
}

function readNodeGenerationResource(node: CanvasNodeData): NodeGenerationResourceInput[] {
    const image = readReferenceImage(node);
    if (image) return [{ nodeId: node.id, type: "image", title: node.title, image }];
    const video = readReferenceVideo(node);
    if (video) return [{ nodeId: node.id, type: "video", title: node.title, video }];
    const audio = readReferenceAudio(node);
    if (audio) return [{ nodeId: node.id, type: "audio", title: node.title, audio }];
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if (resource?.kind === "image" && resource.url) return [{ nodeId: node.id, type: "image", title: node.title, image: { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata?.mimeType || "image/png", dataUrl: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "video" && resource.url) return [{ nodeId: node.id, type: "video", title: node.title, video: { id: node.id, name: `${node.title || node.id}.mp4`, type: node.metadata?.mimeType || "video/mp4", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "audio" && resource.url) return [{ nodeId: node.id, type: "audio", title: node.title, audio: { id: node.id, name: `${node.title || node.id}.mp3`, type: node.metadata?.mimeType || "audio/mpeg", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "text" && resource.text) return [{ nodeId: node.id, type: "text", title: node.title, text: resource.text, autoReferenceNodeIds: node.metadata?.autoReferences, autoReferenceLabels: node.metadata?.autoReferenceLabels }];
    const text = readNodeTextInput(node);
    return text ? [{ nodeId: node.id, type: "text", title: node.title, text, autoReferenceNodeIds: node.metadata?.autoReferences, autoReferenceLabels: node.metadata?.autoReferenceLabels }] : [];
}

function remapReferenceLabels(text: string, labels: Map<string, string>) {
    return text.replace(/@\[([^\]]+)\]/g, (token, label: string) => {
        const nextLabel = labels.get(label);
        return nextLabel ? `@[${nextLabel}]` : token;
    });
}

export function buildNodeResponseMessages(context: NodeGenerationContext): AiTextMessage[] {
    if (!context.referenceImages.length) {
        return [{ role: "user", content: context.prompt }];
    }

    return [
        {
            role: "user",
            content: [{ type: "text" as const, text: buildImageReferencePromptText(context.prompt, context.referenceImages) }, ...context.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))],
        },
    ];
}

export async function hydrateNodeGenerationContext(context: NodeGenerationContext) {
    const { imageToDataUrl } = await import("@/services/image-storage");
    return { ...context, referenceImages: await Promise.all(context.referenceImages.map(async (image) => ({ ...image, dataUrl: await imageToDataUrl(image) }))) };
}

function readNodeTextInput(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return node.metadata?.prompt || "";
}

function textBlock(label: string, text: string) {
    return `【${label}】\n${text}`;
}

function generationLabel(type: NodeGenerationResourceInput["type"], index: number) {
    if (type === "image") return imageReferenceLabel(index);
    if (type === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (type === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function readReferenceImage(node: CanvasNodeData): ReferenceImage | null {
    if (node.type !== CanvasNodeType.Image || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.png`,
        type: node.metadata.mimeType || "image/png",
        dataUrl: node.metadata.content,
        storageKey: node.metadata.storageKey,
    };
}

function readReferenceVideo(node: CanvasNodeData): ReferenceVideo | null {
    if (node.type !== CanvasNodeType.Video || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp4`,
        type: node.metadata.mimeType || "video/mp4",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        bytes: node.metadata.bytes,
        width: node.metadata.naturalWidth,
        height: node.metadata.naturalHeight,
        durationMs: node.metadata.durationMs,
    };
}

function readReferenceAudio(node: CanvasNodeData): ReferenceAudio | null {
    if (node.type !== CanvasNodeType.Audio || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp3`,
        type: node.metadata.mimeType || "audio/mpeg",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        durationMs: node.metadata.durationMs,
    };
}
