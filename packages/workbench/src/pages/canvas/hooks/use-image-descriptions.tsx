import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { CanvasNodeType, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { CanvasDialog } from "@workbench/components/canvas/canvas-dialog";
import { withCanvasSceneViewDescription } from "@workbench/lib/canvas/canvas-scene-reference";
import { requestImageQuestion } from "@workbench/services/api/image";
import { resolveModelForCapability, useEffectiveConfig } from "@workbench/stores/use-config-store";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";

type Target = { id: string; title: string; slotId?: string };
type Failure = { target: Target; detail: string };
type Progress = { total: number; success: number; skipped: number; failed: Failure[]; current?: string; running: boolean };

export function useImageDescriptions(session: CanvasSession, save: (id: string, metadata: CanvasNodeMetadata) => Promise<unknown>) {
    const config = useEffectiveConfig();
    const controller = useRef<AbortController | null>(null);
    const [progress, setProgress] = useState<Progress>();
    useEffect(() => () => controller.current?.abort(), []);

    const run = async (targets: Target[]) => {
        if (!targets.length || controller.current) return;
        const active = new AbortController();
        controller.current = active;
        const signal = AbortSignal.any([session.signal, active.signal]);
        const selectedConfig = { ...config, model: resolveModelForCapability(config, config.textModel, "text") };
        const next: Progress = { total: targets.length, success: 0, skipped: 0, failed: [], running: true };
        const publish = () => { if (!session.signal.aborted) setProgress({ ...next, failed: next.failed.slice() }); };
        publish();
        try {
            for (const target of targets) {
                if (signal.aborted) break;
                const read = () => {
                    const node = session.getSnapshot().nodes.find((node) => node.id === target.id && node.type === CanvasNodeType.Image);
                    const media = target.slotId ? node?.metadata?.images?.find((image) => image.id === target.slotId) : node?.metadata;
                    return { node, media };
                };
                const { node, media } = read();
                const key = media?.storageKey || media?.content;
                if (!node || !media || !key || (media.imageDescription && media.imageDescriptionSource === key)) {
                    next.skipped++;
                    publish();
                    continue;
                }
                const original = node.metadata?.prompt?.trim();
                next.current = `${target.title} · ${original ? "原提示词" : "视觉识别"}`;
                publish();
                try {
                    const instructions = '用简体中文简述可见或原提示词明确表达的人物、场景、视角和道具。返回 JSON {"description":"画面描述","tags":["关键词"]}。';
                    const content = original ? `${instructions}\n\n原提示词：${original}` : [
                        { type: "text" as const, text: instructions },
                        { type: "image_url" as const, image_url: media.storageKey ? { storageKey: media.storageKey } : { url: media.content } },
                    ];
                    const answer = await requestImageQuestion(selectedConfig, [{ role: "user", content }], () => undefined, { signal });
                    signal.throwIfAborted();
                    const parsed = JSON.parse(answer.match(/\{[\s\S]*\}/)?.[0] || "null");
                    if (typeof parsed?.description !== "string" || !parsed.description.trim()) throw new Error("模型未返回有效描述");
                    const result = withCanvasSceneViewDescription(target.title, {
                        description: parsed.description.trim(),
                        tags: Array.isArray(parsed.tags) ? parsed.tags.filter((tag: unknown): tag is string => typeof tag === "string") : [],
                    });
                    const latest = read();
                    if ((latest.media?.storageKey || latest.media?.content) !== key || latest.node?.metadata?.prompt?.trim() !== original) {
                        next.skipped++;
                        continue;
                    }
                    const metadata = { imageDescription: result.description, imageDescriptionTags: result.tags, imageDescriptionSource: key };
                    await save(target.id, target.slotId ? {
                        images: latest.node?.metadata?.images?.map((image) => image.id === target.slotId ? { ...image, ...metadata } : { ...image, imageDescriptionTags: image.imageDescriptionTags && [...image.imageDescriptionTags] }),
                    } : metadata);
                    next.success++;
                } catch (error) {
                    if (!signal.aborted) next.failed.push({ target, detail: error instanceof Error ? error.message : String(error) });
                }
                publish();
            }
        } finally {
            controller.current = null;
            next.running = false;
            next.current = undefined;
            publish();
        }
    };
    const start = (nodes: readonly ReadonlyCanvasNode[]) => {
        const targets = nodes.flatMap((node): Target[] => {
            if (node.type !== CanvasNodeType.Image) return [];
            const images = node.metadata?.images?.filter((image) => image.storageKey || image.content);
            return images?.length ? images.map((image) => ({ id: node.id, title: node.title, slotId: image.id })) : [{ id: node.id, title: node.title }];
        });
        void run(targets);
    };
    const dialog = progress && <CanvasDialog title="批量生成图片描述" open width={480} onClose={() => {
        if (progress.running) controller.current?.abort();
        else setProgress(undefined);
    }}>
        <progress className="w-full" aria-label="描述生成进度" value={progress.success + progress.failed.length + progress.skipped} max={progress.total} />
        <p className="mt-2 text-sm">成功 {progress.success} · 失败 {progress.failed.length} · 跳过 {progress.skipped} · 共 {progress.total}</p>
        {progress.current && <p className="truncate text-sm opacity-70">{progress.current}</p>}
        {!!progress.failed.length && <ul className="mt-2 max-h-48 overflow-auto text-sm">{progress.failed.map(({ target, detail }) =>
            <li key={target.id + (target.slotId || "")}>{target.title} · {detail}</li>)}</ul>}
        <div className="mt-4 flex justify-end gap-2">
            {!progress.running && !!progress.failed.length && <Button variant="outline" onClick={() => void run(progress.failed.map((item) => item.target))}>重试失败项</Button>}
            <Button onClick={() => progress.running ? controller.current?.abort() : setProgress(undefined)}>{progress.running ? "停止" : "关闭"}</Button>
        </div>
    </CanvasDialog>;
    return { start, dialog };
}
