import { requestChatCompletion, requestImageQuestion } from "@/services/api/image";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { imageToVisionDataUrl } from "@/services/image-storage";

export type CanvasImageDescription = {
    description: string;
    tags: string[];
};

const descriptionControllers = new Map<string, Set<AbortController>>();
const pendingNodeDescriptions = new Map<string, { key: string; request: Promise<CanvasImageDescription & { source: string }> }>();

export function forgetCanvasImageDescriptions(nodeIds: Iterable<string>) {
    for (const id of nodeIds) {
        descriptionControllers.get(id)?.forEach((controller) => controller.abort());
        descriptionControllers.delete(id);
        pendingNodeDescriptions.delete(id);
    }
}

async function withDescriptionNodes<T>(nodeIds: string[], signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    for (const id of nodeIds) {
        const active = descriptionControllers.get(id) || new Set<AbortController>();
        active.add(controller);
        descriptionControllers.set(id, active);
    }
    try {
        const result = await run(controller.signal);
        controller.signal.throwIfAborted();
        return result;
    } finally {
        signal?.removeEventListener("abort", abort);
        for (const id of nodeIds) {
            const active = descriptionControllers.get(id);
            active?.delete(controller);
            if (!active?.size) descriptionControllers.delete(id);
        }
    }
}

export function getCanvasImageDescriptionSource(node: CanvasNodeData, fallbackUrl?: string) {
    return getCanvasImageDescriptionSourceForImage({ storageKey: node.metadata?.storageKey, content: node.metadata?.content || fallbackUrl }, node.metadata?.prompt);
}

export function getCanvasImageDescriptionSourceForImage(image: { storageKey?: string; content?: string }, originalPrompt?: string) {
    const source = image.storageKey || image.content || "";
    if (!source) return "";
    const imageKey = source.startsWith("data:") ? `data:${hashImageSource(source)}` : source;
    return `${imageKey}|prompt-v1:${originalPrompt?.trim() ? hashImageSource(originalPrompt.trim()) : "none"}`;
}

export function hasCurrentCanvasImageDescription(node: CanvasNodeData) {
    return Boolean(node.metadata?.imageDescription && node.metadata.imageDescriptionSource === getCanvasImageDescriptionSource(node));
}

export function hasCurrentCanvasImageDescriptionForImage(image: { storageKey?: string; content?: string; imageDescription?: string; imageDescriptionSource?: string }, originalPrompt?: string) {
    return Boolean(image.imageDescription && image.imageDescriptionSource === getCanvasImageDescriptionSourceForImage(image, originalPrompt));
}

export async function generateCanvasImageDescriptionForNode(config: AiConfig, node: CanvasNodeData, signal: AbortSignal, options: { force?: boolean } = {}) {
    signal.throwIfAborted();
    const source = getCanvasImageDescriptionSource(node);
    if (!source) throw new Error("Image content is not ready");
    if (!options.force && hasCurrentCanvasImageDescription(node)) return { description: node.metadata!.imageDescription!, tags: node.metadata?.imageDescriptionTags || [], source };
    const key = `${source}|${config.model}`;
    const pending = pendingNodeDescriptions.get(node.id);
    if (pending?.key === key) return pending.request;
    const request = withDescriptionNodes([node.id], signal, async (activeSignal) => {
        const originalPrompt = node.metadata?.prompt?.trim();
        const dataUrl = originalPrompt ? "" : await imageToVisionDataUrl({ storageKey: node.metadata?.storageKey, url: node.metadata?.content, dataUrl: node.metadata?.content?.startsWith("data:") ? node.metadata.content : undefined });
        activeSignal.throwIfAborted();
        const description = originalPrompt ? await generateCanvasImageDescription(config, originalPrompt, activeSignal) : await generateCanvasImageVisionDescription(config, dataUrl, activeSignal);
        return { ...description, source };
    }).finally(() => {
        if (pendingNodeDescriptions.get(node.id)?.request === request) pendingNodeDescriptions.delete(node.id);
    });
    pendingNodeDescriptions.set(node.id, { key, request });
    return request;
}

export function generateCanvasImageDescription(config: AiConfig, originalPrompt: string, signal?: AbortSignal): Promise<CanvasImageDescription> {
    const source = originalPrompt.trim();
    if (!source) return Promise.reject(new Error("Image has no original generation prompt"));
    return createCanvasImageDescription(config, source, signal);
}

export type CanvasImageDescriptionInput = {
    imageId: string;
    originalPrompt: string;
};

// 视觉识别分支：把图片本体（压缩后 dataURL）发给视觉模型看图生成描述，用于无原始生成提示词的图片（视频尾帧、粘贴图等）。
export function generateCanvasImageVisionDescription(config: AiConfig, imageDataUrl: string, signal?: AbortSignal): Promise<CanvasImageDescription> {
    const model = config.model?.trim() || config.textModel?.trim() || "";
    if (!model) return Promise.reject(new Error("Vision model is not configured"));
    return createCanvasImageVisionDescription(config, imageDataUrl, signal);
}

// 批量版：一次请求携带多张图的原始生成提示词。候选图片只暴露 1 起的连续短编号（image=1、2…），
// 模型回抄编号，前端按编号映射回真实节点 ID，避免长 ID 被抄错后错配。
export function generateCanvasImageDescriptions(config: AiConfig, items: CanvasImageDescriptionInput[], signal?: AbortSignal): Promise<Map<string, CanvasImageDescription>> {
    return withDescriptionNodes(items.map(({ imageId }) => imageId), signal, (activeSignal) => createCanvasImageDescriptions(config, items, activeSignal));
}

async function createCanvasImageDescriptions(config: AiConfig, items: CanvasImageDescriptionInput[], signal: AbortSignal): Promise<Map<string, CanvasImageDescription>> {
    const validItems = items.filter(({ originalPrompt }) => originalPrompt.trim());
    if (!validItems.length) return new Map();
    const prompt = [
        "你是图片资产描述整理助手。请逐条依据每张图片的原始生成提示词，生成用于资产检索的简短描述和关键词。",
        "不要声称看过原图，不要臆测生成图片的实际内容；只提取提示词明确表达的人物、场景、道具、造型和识别名称。",
        "候选图片用从 1 开始的连续编号 image 标识；返回时原样使用输入里的编号，不要编造编号，也不要输出编号以外的任何标识。",
        "每个编号都必须输出且只输出一条。",
        "场景描述和 tags 必须保留该图片的观察视角（正面、背面、左面、右面或俯视图）及对应的空间朝向；同场景不同视图不得省略视角而只返回相同的通用描述。",
        "description 用简体中文，尽量控制在 80 个汉字以内；tags 返回 3 至 8 个简短关键词。",
        '只返回 JSON：{"descriptions":[{"image":1,"description":"简短画面描述","tags":["关键词1","关键词2"]}]}。',
        "<candidate_images>",
        ...validItems.map(({ originalPrompt }, index) => `image=${index + 1}; original_generation_prompt=${JSON.stringify(originalPrompt.trim())}`),
        "</candidate_images>",
    ]
        .filter(Boolean)
        .join("\n");
    const answer = await requestImageQuestion(
        config,
        [
            {
                role: "user",
                content: prompt,
            },
        ],
        () => undefined,
        { signal },
    );

    const result = new Map<string, CanvasImageDescription>();
    const json = answer.match(/\{[\s\S]*\}/)?.[0];
    if (json) {
        try {
            const parsed = JSON.parse(json) as { descriptions?: unknown };
            if (Array.isArray(parsed.descriptions)) {
                for (const item of parsed.descriptions) {
                    if (!item || typeof item !== "object") continue;
                    const { image, description, tags } = item as { image?: unknown; description?: unknown; tags?: unknown };
                    const index = typeof image === "number" && Number.isInteger(image) ? image : typeof image === "string" && /^\d+$/.test(image.trim()) ? Number(image.trim()) : 0;
                    if (index < 1 || index > validItems.length) continue;
                    const imageId = validItems[index - 1].imageId;
                    if (result.has(imageId)) continue;
                    const text = typeof description === "string" ? description.trim().slice(0, 120) : "";
                    if (!text) continue;
                    const tagList = Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.trim()).filter(Boolean).slice(0, 8) : [];
                    result.set(imageId, { description: text, tags: tagList });
                }
            }
        } catch {
            // Fall through to the empty-result error below.
        }
    }
    if (!result.size) throw new Error("AI returned an empty image description batch");
    return result;
}

async function createCanvasImageDescription(config: AiConfig, originalPrompt: string, signal?: AbortSignal): Promise<CanvasImageDescription> {
    const prompt = [
        "你是图片资产描述整理助手。请仅依据这张图片的原始生成提示词，生成用于资产检索的简短描述和关键词。",
        "不要声称看过原图，不要臆测生成图片的实际内容；只提取提示词明确表达的人物、场景、道具、造型和识别名称。",
        "场景描述和 tags 必须保留该图片的观察视角（正面、背面、左面、右面或俯视图）及对应的空间朝向；同场景不同视图不得省略视角而只返回相同的通用描述。",
        "description 用简体中文，尽量控制在 80 个汉字以内；tags 返回 3 至 8 个简短关键词。",
        '只返回 JSON：{"description":"简短画面描述","tags":["关键词1","关键词2"]}。',
        "<original_generation_prompt>",
        originalPrompt,
        "</original_generation_prompt>",
    ]
        .filter(Boolean)
        .join("\n");
    const answer = await requestImageQuestion(
        config,
        [
            {
                role: "user",
                content: prompt,
            },
        ],
        () => undefined,
        { signal },
    );

    return parseCanvasImageDescriptionAnswer(answer);
}

async function createCanvasImageVisionDescription(config: AiConfig, imageDataUrl: string, signal?: AbortSignal): Promise<CanvasImageDescription> {
    const prompt = [
        "你是图片资产描述助手。请仔细观察这张图片，生成用于资产检索的简短描述和关键词。",
        "只描述画面中实际可见的人物、场景、道具、造型和可识别文字，不要臆测画面外信息。",
        "description 用简体中文，尽量控制在 80 个汉字以内；tags 返回 3 至 8 个简短关键词。",
        '只返回 JSON:{"description":"简短画面描述","tags":["关键词1","关键词2"]}。',
    ]
        .filter(Boolean)
        .join("\n");
    const answer = await requestChatCompletion(
        config,
        [
            {
                role: "user",
                content: [
                    { type: "text", text: prompt },
                    { type: "image_url", image_url: { url: imageDataUrl } },
                ],
            },
        ],
        { signal },
    );

    return parseCanvasImageDescriptionAnswer(answer);
}

function parseCanvasImageDescriptionAnswer(answer: string): CanvasImageDescription {
    const json = answer.match(/\{[\s\S]*\}/)?.[0];
    if (json) {
        try {
            const parsed = JSON.parse(json) as { description?: unknown; tags?: unknown };
            const description = typeof parsed.description === "string" ? parsed.description.trim().slice(0, 120) : "";
            const tags = Array.isArray(parsed.tags)
                ? parsed.tags
                      .filter((tag): tag is string => typeof tag === "string")
                      .map((tag) => tag.trim())
                      .filter(Boolean)
                      .slice(0, 8)
                : [];
            if (description) return { description, tags };
        } catch {
            // Fall back to the plain model response below.
        }
    }

    const description = answer
        .replace(/```(?:json)?|```/gi, "")
        .trim()
        .slice(0, 120);
    if (!description) throw new Error("AI returned an empty image description");
    return { description, tags: [] };
}

function hashImageSource(value: string) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${value.length}:${(hash >>> 0).toString(36)}`;
}
