import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";

export function getCanvasSceneReferenceIdentity(title?: string) {
    const match = /^场景\s*·\s*(.+?)\s*·\s*(正面全景|背面全景|左面全景|右面全景|空间俯视图)\s*$/.exec(title || "");
    return match ? { scene: match[1], view: match[2] } : null;
}

export function withCanvasSceneViewDescription(title: string | undefined, value: { description: string; tags: string[] }) {
    const identity = getCanvasSceneReferenceIdentity(title);
    if (!identity) return value;
    const prefix = `${identity.scene} · ${identity.view}：`;
    return {
        description: value.description.startsWith(prefix) ? value.description : `${prefix}${value.description}`,
        tags: [...new Set([identity.scene, identity.view, identity.view.replace("全景", "").replace("空间", ""), ...value.tags])],
    };
}

// 直接补齐已有描述，不重发 AI 请求；新生成、重新生成和图片组描述也经过同一处理。
export function withCanvasSceneViewMetadata(node: CanvasNodeData): CanvasNodeData {
    if (node.type !== CanvasNodeType.Image || !getCanvasSceneReferenceIdentity(node.title)) return node;
    let changed = false;
    const enrich = <T extends { imageDescription?: string; imageDescriptionTags?: string[] }>(value: T): T => {
        if (!value.imageDescription) return value;
        const next = withCanvasSceneViewDescription(node.title, { description: value.imageDescription, tags: value.imageDescriptionTags || [] });
        if (next.description === value.imageDescription && next.tags.join("\n") === (value.imageDescriptionTags || []).join("\n")) return value;
        changed = true;
        return { ...value, imageDescription: next.description, imageDescriptionTags: next.tags };
    };
    const metadata = enrich<CanvasNodeMetadata>(node.metadata || {});
    const images = metadata.images?.map(enrich);
    return changed ? { ...node, metadata: { ...metadata, ...(images ? { images } : {}) } } : node;
}
