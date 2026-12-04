import { Copy, FileText, Image as ImageIcon, Music2, Plus, Puzzle, Video, X } from "lucide-react";
import { App, Popover } from "antd";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { getImagePreviewRevision, imageToDataUrl, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { buildNodeGenerationInputs, resolveComposerGenerationInputs } from "./canvas-node-generation";

export function CanvasNodeReferenceBar({ nodeId, nodes, connectedNodes, onDisconnect, onStartSelection }: { nodeId: string; nodes: CanvasNodeData[]; connectedNodes: CanvasNodeData[]; onDisconnect?: (fromNodeId: string, toNodeId: string) => void; onStartSelection?: (nodeId: string) => void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    // 普通节点沿用自动引用优先；配置正文按实际发送资源排序。
    const references = connectedNodes.flatMap((sourceNode) => (sourceNode.type === CanvasNodeType.Group ? getGroupResourceNodes(sourceNode.id, nodes) : [sourceNode]).map((node) => ({ node, sourceNodeId: sourceNode.id, isAuto: false })));
    const targetNode = nodes.find((node) => node.id === nodeId);
    const autoOwners = [targetNode, ...connectedNodes.flatMap((sourceNode) => sourceNode.type === CanvasNodeType.Group ? getGroupResourceNodes(sourceNode.id, nodes) : [sourceNode])].filter((node): node is CanvasNodeData => Boolean(node && [CanvasNodeType.Text, CanvasNodeType.Config].includes(node.type as CanvasNodeType)));
    const autoReferenceIds = new Set<string>();
    const autoReferences = autoOwners.flatMap((owner) => (owner.metadata?.autoReferences || []).flatMap((id) => {
        const node = nodes.find((item) => item.id === id);
        if (!node || autoReferenceIds.has(node.id) || (getNodeDefinition(node.type)?.resource?.(node)?.kind !== "image" && node.type !== CanvasNodeType.Image)) return [];
        autoReferenceIds.add(node.id);
        const manualReference = references.find((reference) => reference.node.id === node.id);
        return [{ node, sourceNodeId: manualReference?.sourceNodeId || node.id, isAuto: !manualReference }];
    }));
    let orderedReferences = [...autoReferences, ...references.filter(({ node }) => !autoReferenceIds.has(node.id))];
    if (targetNode?.type === CanvasNodeType.Config && typeof targetNode.metadata?.composerContent === "string") {
        const inputs = buildNodeGenerationInputs(nodeId, nodes, connectedNodes.map((node) => ({ id: node.id, fromNodeId: node.id, toNodeId: nodeId })));
        const referenceById = new Map(orderedReferences.map((reference) => [reference.node.id, reference]));
        orderedReferences = resolveComposerGenerationInputs(inputs, targetNode.metadata.composerContent, targetNode.metadata.autoReferenceLabels).flatMap((input) => {
            const reference = referenceById.get(input.nodeId);
            return reference ? [reference] : [];
        });
    }
    const imageReferences = orderedReferences.filter(({ node }) => (getNodeDefinition(node.type)?.resource?.(node)?.kind === "image" || node.type === CanvasNodeType.Image));

    const copyAllReferences = async () => {
        try {
            const items = (
                await Promise.all(
                    imageReferences.map(async ({ node }) => {
                        const content = node.metadata?.content || getNodeDefinition(node.type)?.resource?.(node)?.url;
                        if (!content) return null;
                        const dataUrl = await imageToDataUrl({ storageKey: node.metadata?.storageKey, url: content });
                        if (!dataUrl.startsWith("data:image/")) return null;
                        const baseName = node.title || node.id;
                        const name = /\.(png|jpe?g|webp|gif)$/i.test(baseName) ? baseName : `${baseName}.png`;
                        return { name, dataUrl };
                    }),
                )
            ).filter((item): item is { name: string; dataUrl: string } => Boolean(item));
            if (!items.length) {
                message.error(t("canvas.references.copyFailed"));
                return;
            }
            await writeClipboardImages(items);
            message.success(t(items.length > 1 ? "canvas.references.copiedMultiple" : "canvas.references.copied", { count: items.length }));
        } catch (error) {
            console.error("copyAllReferences failed", error);
            message.error(t("canvas.references.copyFailed"));
        }
    };

    return (
        <div className="mb-2">
            <div className="mb-1.5 text-[11px] font-medium" style={{ color: theme.node.muted }}>{t("canvas.references.title")}</div>
            <div className="thin-scrollbar flex min-h-12 gap-2 overflow-x-auto pb-1">
                {orderedReferences.map(({ node, sourceNodeId, isAuto }) => {
                    const canRemove = !isAuto || (targetNode?.type === CanvasNodeType.Config && targetNode.metadata?.autoReferences?.includes(node.id));
                    return <ReferenceItem key={`${sourceNodeId}:${node.id}`} node={node} onRemove={onDisconnect && canRemove ? () => onDisconnect(sourceNodeId, nodeId) : undefined} />;
                })}
                {imageReferences.length > 0 ? (
                    <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.copyAll")} onClick={() => void copyAllReferences()}>
                        <Copy className="size-4" />
                    </button>
                ) : null}
                <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.select")} onClick={() => onStartSelection?.(nodeId)}>
                    <Plus className="size-4" />
                </button>
            </div>
        </div>
    );
}

// 浏览器一次只能写入一个 ClipboardItem：单张直接写原图；多张像网页里多选图片后 Ctrl+C 一样，
// 按顺序把图片挂进选区复制，剪贴板得到内嵌 data URL 的 HTML，粘贴到富文本网页即成图片。
async function writeClipboardImages(items: { name: string; dataUrl: string }[]) {
    if (items.length === 1 && navigator.clipboard && typeof ClipboardItem !== "undefined") {
        const blob = await fetch(items[0].dataUrl).then((response) => response.blob());
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
        return;
    }
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:0;height:0;overflow:hidden;pointer-events:none;";
    const images = items.map((item) => {
        const image = document.createElement("img");
        image.alt = item.name;
        image.src = item.dataUrl;
        container.appendChild(image);
        return image;
    });
    document.body.appendChild(container);
    try {
        await Promise.all(images.map((image) => image.decode().catch(() => undefined)));
        const selection = window.getSelection();
        const range = document.createRange();
        range.setStartBefore(images[0]);
        range.setEndAfter(images[images.length - 1]);
        selection?.removeAllRanges();
        selection?.addRange(range);
        const copied = document.execCommand("copy");
        selection?.removeAllRanges();
        if (!copied) throw new Error("copy command failed");
    } finally {
        container.remove();
    }
}

function ReferenceItem({ node, onRemove }: { node: CanvasNodeData; onRemove?: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const content = node.metadata?.content || resource?.url;
    const thumbnail = previewUrlFor(node.metadata?.storageKey) || content;
    const Icon = resource?.kind === "image" || node.type === CanvasNodeType.Image ? ImageIcon : resource?.kind === "video" || node.type === CanvasNodeType.Video ? Video : resource?.kind === "audio" || node.type === CanvasNodeType.Audio ? Music2 : resource?.kind === "text" || node.type === CanvasNodeType.Text ? FileText : Puzzle;
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} content={<ReferencePreview node={node} content={content} />}>
            <div className="group relative grid size-12 shrink-0 place-items-center rounded-xl border" style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border }}>
                <span className="grid size-full place-items-center overflow-hidden rounded-[inherit]">
                    {(resource?.kind === "image" || node.type === CanvasNodeType.Image) && thumbnail ? <img src={thumbnail} alt="" className="size-full object-cover" /> : (resource?.kind === "video" || node.type === CanvasNodeType.Video) && content ? <video src={content} className="size-full object-cover" muted /> : <Icon className="size-4 opacity-65" />}
                </span>
                {onRemove ? <button type="button" className="absolute right-0 top-0 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-label={t("canvas.references.disconnect")} title={t("canvas.references.disconnect")} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onRemove(); }}><X className="size-3" /></button> : null}
            </div>
        </Popover>
    );
}

function ReferencePreview({ node, content }: { node: CanvasNodeData; content?: string }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if ((resource?.kind === "image" || node.type === CanvasNodeType.Image) && content) return <img src={content} alt={node.title} className="max-h-52 w-72 rounded-lg object-contain" />;
    if ((resource?.kind === "video" || node.type === CanvasNodeType.Video) && content) return <video src={content} className="max-h-52 w-72 rounded-lg" muted controls />;
    if ((resource?.kind === "audio" || node.type === CanvasNodeType.Audio) && content) return <audio src={content} className="w-72" controls />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}</div>;
}
