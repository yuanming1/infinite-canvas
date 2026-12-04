import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Empty, Input, Modal, Spin } from "antd";
import { Search, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { requestImageQuestion } from "@/services/api/image";
import { buildCanvasResourceReferences } from "@/lib/canvas/canvas-resource-references";
import { buildCanvasAutoReferencePrompt, expandCanvasSceneReferenceMatches, getCanvasTextNodeContent, parseCanvasAutoReferenceMatches, parseCanvasReferenceList, parseCanvasReferenceListBindings, prefilterAutoReferenceCandidates, stripCanvasAutoReferenceMarkers, type CanvasAutoReferenceMatch } from "@/lib/canvas/canvas-auto-reference";
import { withCanvasSceneViewDescription } from "@/lib/canvas/canvas-scene-reference";
import { generateCanvasImageDescriptions, generateCanvasImageDescriptionForNode, getCanvasImageDescriptionSource, type CanvasImageDescription } from "@/lib/canvas/canvas-image-description";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

type MatchView = CanvasAutoReferenceMatch & {
    title: string;
    previewUrl?: string;
};

const IMAGE_DESCRIPTION_BATCH_SIZE = 5;
const IMAGE_DESCRIPTION_MATCH_BATCH_SIZE = 50;

type Props = {
    node: CanvasNodeData | null;
    nodes: CanvasNodeData[];
    open: boolean;
    onClose: () => void;
    onApply: (nodeId: string, matches: CanvasAutoReferenceMatch[]) => void;
    onSaveImageDescriptions: (items: Array<{ nodeId: string; source: string } & CanvasImageDescription>) => void;
};

export function CanvasAutoReferenceDialog({ node, nodes, open, onClose, onApply, onSaveImageDescriptions }: Props) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
    const [error, setError] = useState("");
    const [matches, setMatches] = useState<MatchView[]>([]);
    const [candidates, setCandidates] = useState<MatchView[]>([]);
    const [filterText, setFilterText] = useState("");
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [imageCount, setImageCount] = useState(0);
    const [totalImageCount, setTotalImageCount] = useState(0);
    const [unreadableCount, setUnreadableCount] = useState(0);
    const [missingPromptCount, setMissingPromptCount] = useState(0);
    const [descriptionProgress, setDescriptionProgress] = useState({ completed: 0, total: 0 });
    const [matchProgress, setMatchProgress] = useState({ completed: 0, total: 0 });
    const [prefilterCount, setPrefilterCount] = useState({ kept: 0, total: 0 });
    const [runId, setRunId] = useState(0);
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const sourceText = useMemo(() => (node ? stripCanvasAutoReferenceMarkers(getCanvasTextNodeContent(node), node.metadata?.autoReferenceMarkers) : ""), [node]);
    const listSlots = useMemo(() => node?.type === CanvasNodeType.Config ? parseCanvasReferenceList(sourceText) : [], [node?.type, sourceText]);
    const analysisConfig = useMemo(
        () => ({
            ...globalConfig,
            model: resolveModelForCapability(globalConfig, globalConfig.textModel || node?.metadata?.model || globalConfig.model, "text"),
        }),
        [globalConfig, node?.metadata?.model],
    );
    const visionConfig = useMemo(() => {
        const model = globalConfig.visionModel?.trim() || "";
        return model ? { ...globalConfig, model: resolveModelForCapability(globalConfig, model, "text") } : null;
    }, [globalConfig]);
    const visionReady = Boolean(visionConfig && isAiConfigReady(visionConfig, visionConfig.model));

    useEffect(() => {
        if (!open || !node) return;
        const controller = new AbortController();
        setStatus("loading");
        setError("");
        setMatches([]);
        setCandidates([]);
        setFilterText("");
        setSelectedIds(new Set());
        setImageCount(0);
        setTotalImageCount(0);
        setUnreadableCount(0);
        setMissingPromptCount(0);
        setDescriptionProgress({ completed: 0, total: 0 });
        setMatchProgress({ completed: 0, total: 0 });
        setPrefilterCount({ kept: 0, total: 0 });

        void (async () => {
            try {
                if (!sourceText.trim()) throw new Error(t("canvas.autoReference.emptyText"));
                if (!isAiConfigReady(analysisConfig, analysisConfig.model)) throw new Error(t("canvas.autoReference.configMissing"));
                const imageReferences = buildCanvasResourceReferences(nodesRef.current).filter((reference) => reference.kind === "image");
                setTotalImageCount(imageReferences.length);
                if (!imageReferences.length) throw new Error(t("canvas.autoReference.noImages"));

                const missingReferences = imageReferences.filter((reference) => {
                    const imageNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                    const source = imageNode ? getCanvasImageDescriptionSource(imageNode, reference.previewUrl) : "";
                    return !imageNode?.metadata?.imageDescription || imageNode.metadata.imageDescriptionSource !== source;
                });
                const missingPromptReferences = missingReferences.filter((reference) => {
                    const imageNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                    return !imageNode?.metadata?.prompt?.trim();
                });
                const pendingDescriptionReferences = missingReferences.flatMap((reference) => {
                    const imageNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                    if (!imageNode?.metadata?.prompt?.trim()) return [];
                    const source = getCanvasImageDescriptionSource(imageNode, reference.previewUrl);
                    return source ? [{ reference, imageNode, source }] : [];
                });
                const pendingVisionReferences = visionReady
                    ? missingPromptReferences.flatMap((reference) => {
                          const imageNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                          const source = imageNode ? getCanvasImageDescriptionSource(imageNode, reference.previewUrl) : "";
                          if (!imageNode || !source) return [];
                          return [{ reference, imageNode, source }];
                      })
                    : [];
                setMissingPromptCount(visionReady ? 0 : missingPromptReferences.length);
                setDescriptionProgress({ completed: 0, total: pendingDescriptionReferences.length + pendingVisionReferences.length });
                const descriptions: Array<{ reference: (typeof imageReferences)[number]; description: string; tags: string[] }> = [];
                for (const reference of imageReferences) {
                    const imageNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                    if (!imageNode) continue;
                    const source = getCanvasImageDescriptionSource(imageNode, reference.previewUrl);
                    if (!source || !imageNode.metadata?.imageDescription || imageNode.metadata.imageDescriptionSource !== source) continue;
                    const description = withCanvasSceneViewDescription(reference.title, { description: imageNode.metadata.imageDescription, tags: imageNode.metadata?.imageDescriptionTags || [] });
                    descriptions.push({ reference, ...description });
                    if (description.description !== imageNode.metadata.imageDescription || description.tags.join("\n") !== (imageNode.metadata.imageDescriptionTags || []).join("\n")) onSaveImageDescriptions([{ nodeId: imageNode.id, source, ...description }]);
                }
                // 描述生成按批请求（每批 IMAGE_DESCRIPTION_BATCH_SIZE 张，携带 imageId 对号）；一批失败只跳过该批。
                let completed = 0;
                for (let offset = 0; offset < pendingDescriptionReferences.length; offset += IMAGE_DESCRIPTION_BATCH_SIZE) {
                    if (controller.signal.aborted) return;
                    const batch = pendingDescriptionReferences.slice(offset, offset + IMAGE_DESCRIPTION_BATCH_SIZE);
                    try {
                        const batchDescriptions = await generateCanvasImageDescriptions(
                            analysisConfig,
                            batch.map(({ imageNode }) => ({ imageId: imageNode.id, originalPrompt: imageNode.metadata?.prompt || "" })),
                            controller.signal,
                        );
                        for (const { reference, imageNode, source } of batch) {
                            const generated = batchDescriptions.get(imageNode.id);
                            if (!generated) continue;
                            const description = withCanvasSceneViewDescription(reference.title, generated);
                            descriptions.push({ reference, ...description });
                            onSaveImageDescriptions([{ nodeId: imageNode.id, source, ...description }]);
                        }
                    } catch {
                        if (controller.signal.aborted) return;
                    }
                    completed += batch.length;
                    setDescriptionProgress({ completed, total: pendingDescriptionReferences.length + pendingVisionReferences.length });
                }
                // 无提示词图片走视觉识别逐张看图生成描述（串行，避免视觉模型限流）。
                for (const { reference, imageNode, source } of pendingVisionReferences) {
                    if (controller.signal.aborted) return;
                    try {
                        const description = withCanvasSceneViewDescription(reference.title, await generateCanvasImageDescriptionForNode(visionConfig!, { ...imageNode, metadata: { ...imageNode.metadata, content: imageNode.metadata?.content || reference.previewUrl } }, controller.signal));
                        descriptions.push({ reference, ...description });
                        onSaveImageDescriptions([{ nodeId: imageNode.id, source, ...description }]);
                    } catch {
                        if (controller.signal.aborted) return;
                    }
                    completed += 1;
                    setDescriptionProgress({ completed, total: pendingDescriptionReferences.length + pendingVisionReferences.length });
                }
                if (controller.signal.aborted) return;
                setImageCount(descriptions.length);
                setUnreadableCount(imageReferences.length - descriptions.length);
                if (!descriptions.length) throw new Error(t("canvas.autoReference.noReadableImages"));

                // 「@[图片N] = （说明）」清单约定：配置正文自带编号引用清单时按清单绑定，不做预筛，保证清单里的图都在候选内。
                const manualImageIds = new Set(listSlots.flatMap((slot) => Array.from(sourceText.slice(slot.insertAt, slot.lineEnd).matchAll(/@\[node:([^\]]+)\]/g), (match) => match[1])));
                const unboundSlots = listSlots.filter((slot) => !/@\[node:[^\]]+\]/.test(sourceText.slice(slot.insertAt, slot.lineEnd)));
                let matchDescriptions = descriptions;
                if (listSlots.length) matchDescriptions = descriptions.filter(({ reference }) => !manualImageIds.has(reference.nodeId));
                if (!listSlots.length) {
                    const candidateIds = prefilterAutoReferenceCandidates(sourceText, descriptions.map(({ reference, description, tags }) => ({ nodeId: reference.nodeId, title: reference.title, description, tags })));
                    matchDescriptions = descriptions.filter(({ reference }) => candidateIds.has(reference.nodeId));
                    setPrefilterCount({ kept: matchDescriptions.length, total: descriptions.length });
                }

                const batchCount = Math.ceil(matchDescriptions.length / IMAGE_DESCRIPTION_MATCH_BATCH_SIZE);
                setMatchProgress({ completed: 0, total: batchCount });
                const mergedMatches = new Map<string, CanvasAutoReferenceMatch>();
                const slotBindings = new Map<number, string>();
                for (let offset = 0; offset < matchDescriptions.length; offset += IMAGE_DESCRIPTION_MATCH_BATCH_SIZE) {
                    if (controller.signal.aborted) return;
                    const batch = matchDescriptions.slice(offset, offset + IMAGE_DESCRIPTION_MATCH_BATCH_SIZE);
                    const pendingSlots = unboundSlots.filter((slot) => !slotBindings.has(slot.slot));
                    // 候选图片只暴露 1 起的连续短编号，模型回抄编号，前端映射回节点 ID，避免长 ID 抄错。
                    const imageDescriptions = batch.map(({ reference, description, tags }, index) => `image=${index + 1}; title=${JSON.stringify(reference.title)}; description=${JSON.stringify(description)}; tags=${JSON.stringify(tags)}`).join("\n");
                    const instruction = buildCanvasAutoReferencePrompt(sourceText, imageDescriptions, pendingSlots);
                    const answer = await requestImageQuestion(analysisConfig, [{ role: "user", content: instruction }], () => undefined, { signal: controller.signal });
                    if (controller.signal.aborted) return;
                    if (listSlots.length) {
                        for (const binding of parseCanvasReferenceListBindings(answer, pendingSlots, new Set(batch.map((_, index) => String(index + 1))), t("canvas.autoReference.invalidResponse"))) {
                            const nodeId = batch[Number(binding.image) - 1]?.reference.nodeId;
                            if (nodeId && !slotBindings.has(binding.slot) && !Array.from(slotBindings.values()).includes(nodeId)) slotBindings.set(binding.slot, nodeId);
                        }
                    }
                    const batchMatches = parseCanvasAutoReferenceMatches(answer, sourceText, new Set(batch.map((_, index) => String(index + 1))), t("canvas.autoReference.invalidResponse"));
                    for (const match of batchMatches) {
                        const nodeId = batch[Number(match.imageId) - 1]?.reference.nodeId;
                        if (!nodeId || manualImageIds.has(nodeId)) continue;
                        const previous = mergedMatches.get(nodeId);
                        mergedMatches.set(nodeId, { ...previous, ...match, imageId: nodeId, ...(listSlots.length ? { slot: undefined } : {}), quotes: [...new Set([...(previous?.quotes || []), ...match.quotes])] });
                    }
                    setMatchProgress({ completed: Math.floor(offset / IMAGE_DESCRIPTION_MATCH_BATCH_SIZE) + 1, total: batchCount });
                }
                if (controller.signal.aborted) return;
                const boundIds = new Set(slotBindings.values());
                const parsed: CanvasAutoReferenceMatch[] = [...mergedMatches.values()].filter((match) => !boundIds.has(match.imageId));
                for (const slot of listSlots) {
                    const imageId = slotBindings.get(slot.slot);
                    if (imageId) parsed.push({ imageId, quotes: [slot.text], slot: slot.slot });
                }
                const viewMatches: MatchView[] = [];
                for (const match of expandCanvasSceneReferenceMatches(parsed, imageReferences, manualImageIds, unboundSlots)) {
                    const reference = imageReferences.find((candidate) => candidate.nodeId === match.imageId);
                    const imageNode = nodesRef.current.find((candidate) => candidate.id === match.imageId);
                    if (!reference) continue;
                    const previewUrl = reference.previewUrl || imageNode?.metadata?.content;
                    const imageDescription = imageNode?.metadata?.imageDescription;
                    viewMatches.push({ ...match, title: reference.title, description: match.description || (imageDescription ? `${reference.title}，${imageDescription}` : reference.title), ...(previewUrl ? { previewUrl } : {}) });
                }
                setMatches(viewMatches);
                // AI 匹配不准时允许手动勾选补充：把其余画布图片也列进候选，正文已手动绑定的图除外。
                const matchedIds = new Set(viewMatches.map((match) => match.imageId));
                const manualCandidates: MatchView[] = [];
                for (const reference of imageReferences) {
                    if (matchedIds.has(reference.nodeId) || manualImageIds.has(reference.nodeId)) continue;
                    const imageNode = nodesRef.current.find((candidate) => candidate.id === reference.nodeId);
                    const previewUrl = reference.previewUrl || imageNode?.metadata?.content;
                    const imageDescription = imageNode?.metadata?.imageDescription;
                    manualCandidates.push({ imageId: reference.nodeId, quotes: [], title: reference.title, description: imageDescription ? `${reference.title}，${imageDescription}` : reference.title, ...(previewUrl ? { previewUrl } : {}) });
                }
                setCandidates([...viewMatches, ...manualCandidates]);
                setSelectedIds(new Set(viewMatches.map((match) => match.imageId)));
                setStatus("ready");
            } catch (reason) {
                if (controller.signal.aborted) return;
                setError(reason instanceof Error ? reason.message : t("canvas.autoReference.failed"));
                setStatus("error");
            }
        })();

        return () => controller.abort();
    }, [analysisConfig, isAiConfigReady, listSlots, node?.id, onSaveImageDescriptions, open, runId, sourceText, t, visionConfig, visionReady]);

    const selectedMatches = candidates.filter((match) => selectedIds.has(match.imageId));
    const matchedIds = new Set(matches.map((match) => match.imageId));
    const manualCount = candidates.length - matches.length;
    const normalizedFilter = filterText.trim().toLowerCase();
    const filterMatch = (match: MatchView) => !normalizedFilter || `${match.title}${match.description || ""}`.toLowerCase().includes(normalizedFilter);
    const visibleMatches = matches.filter(filterMatch);
    const visibleManualCandidates = candidates.filter((match) => !matchedIds.has(match.imageId) && filterMatch(match));

    const renderCandidate = (match: MatchView) => (
        <div key={match.imageId} className="flex gap-3 rounded-xl border p-3 transition" style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke }}>
            <Checkbox
                checked={selectedIds.has(match.imageId)}
                onChange={(event) =>
                    setSelectedIds((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(match.imageId);
                        else next.delete(match.imageId);
                        return next;
                    })
                }
            />
            <img src={match.previewUrl} alt={match.title} className="size-[76px] shrink-0 rounded-lg object-cover" />
            <div className="min-w-0 flex-1 space-y-1.5">
                <div className="truncate text-sm font-medium" style={{ color: theme.node.text }}>
                    {match.title}
                </div>
                {match.description && match.description !== match.title ? (
                    <div className="line-clamp-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                        {match.description}
                    </div>
                ) : null}
                {match.quotes.map((quote, index) => (
                    <div key={`${match.imageId}:${index}`} className="rounded-md px-2 py-1 text-xs leading-5" style={{ background: theme.node.fill, color: theme.node.muted }}>
                        “{quote}”
                    </div>
                ))}
            </div>
        </div>
    );
    const unboundSlots = listSlots.filter((slot) => !/@\[node:[^\]]+\]/.test(sourceText.slice(slot.insertAt, slot.lineEnd)) && !selectedMatches.some((match) => match.slot === slot.slot));
    const hasExistingReferences = Boolean(node?.metadata?.autoReferences?.length);

    const apply = () => {
        if (!node || !selectedMatches.length) return;
        onApply(
            node.id,
            selectedMatches.map(({ imageId, quotes, slot, title, description }) => ({ imageId, quotes, slot, title, description })),
        );
        onClose();
    };

    const clear = () => {
        if (!node) return;
        onApply(node.id, []);
        onClose();
    };

    return (
        <Modal
            title={
                <span className="flex items-center gap-2">
                    <Sparkles className="size-4" />
                    {t("canvas.autoReference.title")}
                </span>
            }
            open={open && Boolean(node)}
            centered
            width={680}
            destroyOnHidden
            onCancel={onClose}
            footer={
                <div className="flex items-center justify-between gap-3">
                    <Button onClick={() => setRunId((value) => value + 1)} disabled={status === "loading"}>
                        {t("canvas.autoReference.retry")}
                    </Button>
                    <div className="flex items-center gap-2">
                        {hasExistingReferences ? (
                            <Button danger type="text" disabled={status === "loading"} onClick={clear}>
                                {t("canvas.autoReference.clear")}
                            </Button>
                        ) : null}
                        <Button onClick={onClose}>{t("common.cancel")}</Button>
                        <Button type="primary" disabled={status !== "ready" || !selectedMatches.length} onClick={apply}>
                            {t("canvas.autoReference.apply", { count: selectedMatches.length })}
                        </Button>
                    </div>
                </div>
            }
        >
            <div className="space-y-3" data-canvas-no-zoom>
                <p className="text-sm" style={{ color: theme.node.muted }}>
                    {t("canvas.autoReference.description")}
                </p>
                {status === "ready" && unboundSlots.length ? (
                    <div className="space-y-1 text-sm" role="status" style={{ color: theme.node.text }}>
                        <p>{t("canvas.autoReference.unboundSlots")}</p>
                        {unboundSlots.map((slot) => <div key={slot.slot}>@图片{slot.slot} = {slot.text}</div>)}
                        <p className="text-xs" style={{ color: theme.node.muted }}>{t("canvas.autoReference.unboundSlotsHint")}</p>
                    </div>
                ) : null}
                {status === "loading" ? (
                    <div className="flex min-h-48 flex-col items-center justify-center gap-3" style={{ color: theme.node.muted }}>
                        <Spin />
                        <span className="text-sm">{t("canvas.autoReference.analyzing", { count: totalImageCount })}</span>
                        {descriptionProgress.total > 0 ? (
                            <span className="text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.autoReference.descriptionProgress", descriptionProgress)}
                            </span>
                        ) : null}
                        {missingPromptCount > 0 ? (
                            <span className="text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.autoReference.missingPromptSkipped", { count: missingPromptCount })}
                            </span>
                        ) : null}
                        {prefilterCount.total > 0 ? (
                            <span className="text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.autoReference.prefilter", prefilterCount)}
                            </span>
                        ) : null}
                        {matchProgress.total > 0 ? (
                            <span className="text-xs" style={{ color: theme.node.muted }}>
                                {t("canvas.autoReference.matchingProgress", { ...matchProgress, batchSize: IMAGE_DESCRIPTION_MATCH_BATCH_SIZE })}
                            </span>
                        ) : null}
                    </div>
                ) : status === "error" ? (
                    <div className="rounded-xl border p-4 text-sm" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                        {error}
                    </div>
                ) : candidates.length ? (
                    <>
                        <div className="flex items-center justify-between text-xs" style={{ color: theme.node.muted }}>
                            <span>
                                {t("canvas.autoReference.matchCount", { count: matches.length })}
                                {manualCount ? ` · ${t("canvas.autoReference.pickableCount", { count: manualCount })}` : ""}
                            </span>
                            <span>
                                {t("canvas.autoReference.readableImages", { count: imageCount })}
                                {unreadableCount ? ` · ${t("canvas.autoReference.skippedImages", { count: unreadableCount })}` : ""}
                            </span>
                        </div>
                        <Input
                            allowClear
                            size="small"
                            value={filterText}
                            onChange={(event) => setFilterText(event.target.value)}
                            prefix={<Search className="size-3.5" />}
                            placeholder={t("canvas.autoReference.searchPlaceholder")}
                        />
                        <div className="thin-scrollbar max-h-[52vh] space-y-2 overflow-y-auto pr-1">
                            {visibleMatches.map(renderCandidate)}
                            {visibleManualCandidates.length ? (
                                <>
                                    <div className="flex items-center gap-3 pt-1">
                                        <span className="shrink-0 text-xs" style={{ color: theme.node.muted }}>
                                            {t("canvas.autoReference.manualSection")}
                                        </span>
                                        <div className="h-px flex-1" style={{ background: theme.node.stroke }} />
                                    </div>
                                    {visibleManualCandidates.map(renderCandidate)}
                                </>
                            ) : null}
                        </div>
                    </>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ color: theme.node.muted }}>{t("canvas.autoReference.noMatches")}</span>} />
                )}
            </div>
        </Modal>
    );
}
