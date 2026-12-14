import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { formatConfigReference, getComposerImageLabels, removeComposerReferences } from "@infinite-canvas/shared/canvas/config-references";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { CanvasDialog } from "./canvas-dialog";
import { buildCanvasAutoReferencePrompt, expandCanvasSceneReferenceMatches, insertConfigAutoReferenceMarkers, parseCanvasAutoReferenceMatches, parseCanvasReferenceList, parseCanvasReferenceListBindings, prefilterAutoReferenceCandidates, type CanvasAutoReferenceMatch } from "@workbench/lib/canvas/canvas-auto-reference";
import { requestImageQuestion } from "@workbench/services/api/image";
import { loadImagePreview } from "@workbench/services/image-storage";
import { withCanvasSceneViewDescription } from "@workbench/lib/canvas/canvas-scene-reference";
import type { AiConfig } from "@workbench/stores/use-config-store";

export function CanvasAutoReferenceDialog({ prompt, nodes, previous, config, signal, onClose, onApply }: {
    prompt: string;
    nodes: readonly ReadonlyCanvasNode[];
    previous: readonly string[];
    config: AiConfig;
    signal: AbortSignal;
    onClose: () => void;
    onApply: (prompt: string, ids: string[]) => Promise<void>;
}) {
    const [matches, setMatches] = useState<CanvasAutoReferenceMatch[]>([]);
    const [images, setImages] = useState<Record<string, string>>({});
    const [selection, setSelection] = useState(() => new Set(previous));
    const [busy, setBusy] = useState(false);
    const [searched, setSearched] = useState(false);
    const [query, setQuery] = useState("");
    const [error, setError] = useState("");
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);

    const labelById = new Map(Array.from(getComposerImageLabels(prompt), ([label, id]) => [id, label]));
    const displayed = new Map(nodes.filter((node) => previous.includes(node.id)).map((node) => [node.id, {
        imageId: node.id, title: node.title, quotes: [], slot: Number(labelById.get(node.id)?.slice(2)) || undefined,
    } as CanvasAutoReferenceMatch]));
    for (const match of matches) displayed.set(match.imageId, match);
    const manualIds = new Set(getComposerImageLabels(removeComposerReferences(prompt, new Set(previous))).values());
    const extra = nodes.filter((node) => node.type === CanvasNodeType.Image && (node.metadata?.storageKey || node.metadata?.content) &&
        !displayed.has(node.id) && !manualIds.has(node.id));
    for (const node of extra) {
        if (selection.has(node.id)) displayed.set(node.id, { imageId: node.id, title: node.title, quotes: [] });
    }

    const search = async () => {
        if (request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const active = AbortSignal.any([controller.signal, signal]);
        setBusy(true);
        setError("");
        try {
            const source = removeComposerReferences(prompt, new Set(previous));
            const manual = new Set(getComposerImageLabels(source).values());
            const all = nodes.filter((node) => node.type === CanvasNodeType.Image && (node.metadata?.storageKey || node.metadata?.content)).map((node) => ({
                nodeId: node.id,
                title: node.title,
                ...withCanvasSceneViewDescription(node.title, {
                    description: node.metadata?.imageDescription || node.metadata?.prompt || "",
                    tags: [...(node.metadata?.imageDescriptionTags || [])],
                }),
            }));
            const ids = prefilterAutoReferenceCandidates(source, all);
            const candidates = all.filter((candidate) => ids.has(candidate.nodeId) && !manual.has(candidate.nodeId));
            if (!source.trim() || !candidates.length) throw new Error("需要提示词和可用的画布图片。");
            const slots = parseCanvasReferenceList(source);
            const openSlots = slots.filter((slot) => !slot.text.startsWith("@[node:"));
            const invalid = "模型未返回有效的参考图匹配。";
            const catalog = candidates.map(({ title, description, tags }, i) => `image=${i + 1} ${JSON.stringify({ title, description, tags })}`).join("\n");
            const answer = await requestImageQuestion(config, [{ role: "user", content: buildCanvasAutoReferencePrompt(source, catalog, openSlots) }], () => undefined, { signal: active });
            const numbers = new Set(candidates.map((_, i) => String(i + 1)));
            const bindings = parseCanvasReferenceListBindings(answer, openSlots, numbers, invalid);
            const boundNumbers = new Set(bindings.map((binding) => binding.image));
            const found = [
                ...bindings.map(({ slot, image }) => ({ imageId: image, quotes: [], slot })),
                ...parseCanvasAutoReferenceMatches(answer, source, numbers, invalid).filter((match) => !boundNumbers.has(match.imageId)),
            ].map((match) => {
                const candidate = candidates[Number(match.imageId) - 1];
                return { ...match, imageId: candidate.nodeId, title: candidate.title };
            });
            const expanded = expandCanvasSceneReferenceMatches(found, all, manual, openSlots);
            active.throwIfAborted();
            setMatches(expanded);
            setSelection((current) => new Set([...current, ...expanded.map((match) => match.imageId)]));
            setSearched(true);
            const byId = new Map(nodes.map((node) => [node.id, node]));
            const previews = await Promise.all(expanded.map(async ({ imageId }) => {
                const node = byId.get(imageId);
                return [imageId, await loadImagePreview(node?.metadata?.storageKey) || node?.metadata?.content || ""] as const;
            }));
            if (!active.aborted) setImages(Object.fromEntries(previews));
        } catch (error) {
            if (!active.aborted) setError(error instanceof Error ? error.message : String(error));
        } finally {
            request.current = null;
            if (!active.aborted) setBusy(false);
        }
    };

    const apply = async () => {
        setBusy(true);
        try {
            const kept = [...displayed.values()].filter((match) => selection.has(match.imageId));
            const next = removeComposerReferences(prompt, new Set(previous.filter((id) => !selection.has(id))));
            const selected = kept.filter((match) => !next.includes(formatConfigReference(match.imageId)));
            const text = insertConfigAutoReferenceMarkers(next, selected).content;
            await onApply(text, kept.map((match) => match.imageId));
            onClose();
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
            setBusy(false);
        }
    };

    return <CanvasDialog title="自动引用图片" open width={560} onClose={onClose}>
        <div className="space-y-3">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void search()}>{busy ? "处理中…" : "匹配画布图片"}</Button>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {searched && !displayed.size && <p role="status" className="text-sm">未找到匹配图片。</p>}
            <div className="max-h-44 space-y-1 overflow-auto">
                {[...displayed.values()].map((match) => <label key={match.imageId} className="flex items-center gap-3 rounded-md px-2 py-1 hover:bg-muted">
                    <input type="checkbox" checked={selection.has(match.imageId)} onChange={(event) => setSelection((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(match.imageId);
                        else next.delete(match.imageId);
                        return next;
                    })} />
                    {images[match.imageId] && <img src={images[match.imageId]} alt="" className="size-10 rounded object-cover" />}
                    <span className="min-w-0 text-sm">{match.title || match.imageId}{match.description && <span className="block text-xs opacity-70">{match.description}</span>}</span>
                </label>)}
            </div>
            <input type="search" value={query} placeholder="按名称或描述搜索其他图片" aria-label="搜索其他图片"
                className="w-full rounded-md border bg-background px-2 py-1 text-sm" onChange={(event) => setQuery(event.target.value)} />
            <div className="max-h-44 overflow-auto">
                {extra.filter((node) => !selection.has(node.id) &&
                    `${node.title} ${node.metadata?.imageDescription ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map((node) => <button type="button" key={node.id}
                    className="block w-full truncate rounded px-2 py-1 text-left text-sm hover:bg-muted" onClick={() => {
                        setSelection((current) => new Set([...current, node.id]));
                        void loadImagePreview(node.metadata?.storageKey).then((url) => {
                            setImages((current) => ({ ...current, [node.id]: url || node.metadata?.content || "" }));
                        }).catch(() => undefined);
                    }}>添加 {node.title}</button>)}
            </div>
            <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={onClose}>取消</Button>
                <Button type="button" disabled={busy || (!selection.size && !previous.length)} onClick={() => void apply()}>应用</Button>
            </div>
        </div>
    </CanvasDialog>;
}
