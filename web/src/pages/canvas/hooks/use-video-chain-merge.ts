import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { App } from "antd";
import { nanoid } from "nanoid";
import { useTranslation } from "react-i18next";

import { getVideoMergeChain } from "@/lib/canvas/canvas-video-chain";
import { videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { deleteStoredMedia, uploadMediaFile } from "@/services/file-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

type MergeJob = { controller: AbortController; sourceIds: string[]; phase: "pending" | "waiting" | "running"; sourceVersions?: string[]; savedKey?: string };

function discardUncommittedMedia(job: MergeJob, nodes: CanvasNodeData[]) {
    const key = job.savedKey;
    if (!key || nodes.some((node) => node.metadata?.storageKey === key)) return;
    job.savedKey = undefined;
    void deleteStoredMedia([key]).catch(() => undefined);
}

function buildMergeResult(chain: CanvasNodeData[], occupied: CanvasNodeData[], t: (key: string, options?: Record<string, unknown>) => string): CanvasNodeData {
    const first = chain[0];
    const size = fitNodeSize(first.metadata?.naturalWidth || first.width, first.metadata?.naturalHeight || first.height, 420, 420);
    const position = { x: Math.max(...chain.map((node) => node.position.x + node.width)) + 96, y: chain[chain.length - 1].position.y };
    let collision: CanvasNodeData | undefined;
    while ((collision = occupied.find((node) => position.x < node.position.x + node.width + 32 && position.x + size.width + 32 > node.position.x && position.y < node.position.y + node.height + 32 && position.y + size.height + 32 > node.position.y))) position.y = collision.position.y + collision.height + 96;
    return { id: `video-merge-${nanoid()}`, type: CanvasNodeType.Video, title: t("canvas.videoMerge.resultTitle", { names: chain.map((node) => node.title).join(" → ") }), position, ...size, metadata: { status: "loading", videoMerge: { sourceNodeIds: chain.map((node) => node.id), stage: "waiting" } } };
}

function sourcesLinked(result: CanvasNodeData, connections: CanvasConnection[]) {
    const merge = result.metadata?.videoMerge;
    if (!merge) return false;
    return merge.sourceNodeIds.every((id, index) => !index || connections.some((connection) => connection.fromNodeId === merge.sourceNodeIds[index - 1] && connection.toNodeId === id));
}
type Options = {
    projectId: string;
    projectLoaded: boolean;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    applyingHistoryRef: MutableRefObject<boolean>;
};

export function useVideoChainMerge({ projectId, projectLoaded, nodes, connections, setNodes, applyingHistoryRef }: Options) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const graph = useRef({ nodes, connections, projectId });
    const jobs = useRef(new Map<string, MergeJob>());
    const previous = useRef<Set<string> | null>(null);

    useLayoutEffect(() => { graph.current = { nodes, connections, projectId }; }, [nodes, connections, projectId]);
    useEffect(() => () => {
        jobs.current.forEach((job) => { job.controller.abort(); discardUncommittedMedia(job, graph.current.nodes); });
        jobs.current.clear();
        previous.current = null;
    }, [projectId]);

    const stop = useCallback((id: string, reason = t("canvas.videoMerge.canceled")) => {
        const job = jobs.current.get(id);
        if (!job) return;
        job.controller.abort();
        discardUncommittedMedia(job, graph.current.nodes);
        jobs.current.delete(id);
        setNodes((current) => current.map((node) => node.id === id ? { ...node, metadata: { ...node.metadata, status: "error", errorDetails: reason } } : node));
    }, [setNodes, t]);

    const retry = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Video || !node.metadata?.videoMerge) return false;
        jobs.current.get(node.id)?.controller.abort();
        jobs.current.set(node.id, { controller: new AbortController(), sourceIds: node.metadata.videoMerge.sourceNodeIds, phase: "waiting" });
        setNodes((current) => current.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: "loading", errorDetails: undefined, videoMerge: { ...node.metadata!.videoMerge!, progress: undefined, stage: "waiting" } } } : item));
        return true;
    }, [setNodes]);

    useEffect(() => {
        if (!projectLoaded) { previous.current = null; return; }
        const ids = new Set(connections.map((connection) => connection.id));
        const added = previous.current ? connections.filter((connection) => !previous.current!.has(connection.id)) : [];
        previous.current = ids;
        if (applyingHistoryRef.current) return;
        const chains = new Map<string, CanvasNodeData[]>();
        for (const connection of added) {
            try {
                const chain = getVideoMergeChain(nodes, connections, connection);
                if (chain.length > 1) chains.set(chain.map((node) => node.id).join("\0"), chain);
            } catch (error) {
                message.warning(t(error instanceof Error && error.message === "cycle" ? "canvas.videoMerge.cycle" : "canvas.videoMerge.branch"));
            }
        }
        const created: CanvasNodeData[] = [];
        for (const chain of chains.values()) {
            const result = buildMergeResult(chain, [...nodes, ...created].filter((node) => node.type !== CanvasNodeType.Group), t);
            created.push(result);
            jobs.current.set(result.id, { controller: new AbortController(), sourceIds: result.metadata!.videoMerge!.sourceNodeIds, phase: "pending" });
        }
        if (created.length) setNodes((current) => [...current, ...created.filter((result) => result.metadata!.videoMerge!.sourceNodeIds.every((id) => current.some((node) => node.id === id && node.type === CanvasNodeType.Video)))]);
    }, [applyingHistoryRef, connections, message, nodes, projectLoaded, projectId, setNodes, t]);

    useEffect(() => {
        if (!projectLoaded) return;
        const byId = new Map(nodes.map((node) => [node.id, node]));
        for (const node of nodes) {
            if (node.type === CanvasNodeType.Video && node.metadata?.videoMerge && node.metadata.status === "loading" && !jobs.current.has(node.id)) jobs.current.set(node.id, { controller: new AbortController(), sourceIds: node.metadata.videoMerge.sourceNodeIds, phase: "waiting" });
        }
        for (const [id, job] of jobs.current) {
            const result = byId.get(id);
            // A freshly enqueued node is committed by the next render.
            if (!result && job.phase === "pending") { job.phase = "waiting"; continue; }
            if (job.phase === "pending") job.phase = "waiting";
            if (!result || result.metadata?.status !== "loading") {
                job.controller.abort();
                discardUncommittedMedia(job, nodes);
                jobs.current.delete(id);
                continue;
            }
            const sources = job.sourceIds.map((sourceId) => byId.get(sourceId));
            const linked = sourcesLinked(result, connections);
            if (sources.length < 2 || sources.some((source) => !source || source.type !== CanvasNodeType.Video) || !linked) {
                stop(id, t("canvas.videoMerge.inputsChanged"));
                continue;
            }
            if (job.phase === "running") {
                if (sources.some((source, index) => source?.metadata?.status === "loading" || source?.metadata?.status === "error" || (source?.metadata?.storageKey || source?.metadata?.content) !== job.sourceVersions?.[index])) stop(id, t("canvas.videoMerge.inputsChanged"));
                continue;
            }
            if (sources.some((source) => source?.metadata?.status === "error")) {
                stop(id, t("canvas.videoMerge.inputFailed"));
                continue;
            }
            if (sources.some((source) => source?.metadata?.status === "loading" || !(source?.metadata?.content || source?.metadata?.storageKey))) continue;
            job.phase = "running";
            job.sourceVersions = sources.map((source) => source!.metadata!.storageKey || source!.metadata!.content!);
            const scope = projectId;
            const sourceMetadata = { sourceNodeIds: job.sourceIds };
            const active = () => !job.controller.signal.aborted && jobs.current.get(id) === job && graph.current.projectId === scope && graph.current.nodes.some((node) => node.id === id && node.metadata?.status === "loading" && sourcesLinked(node, graph.current.connections)) && job.sourceIds.every((sourceId, index) => {
                const source = graph.current.nodes.find((node) => node.id === sourceId);
                return source && source.metadata?.status !== "loading" && source.metadata?.status !== "error" && (source.metadata?.storageKey || source.metadata?.content) === job.sourceVersions?.[index];
            });
            const update = (metadata: Partial<CanvasNodeMetadata>, size?: { width: number; height: number }) => {
                if (!active()) return;
                setNodes((current) => {
                    if (job.controller.signal.aborted || jobs.current.get(id) !== job || graph.current.projectId !== scope || !current.some((node) => node.id === id && node.metadata?.status === "loading" && sourcesLinked(node, graph.current.connections))) return current;
                    if (job.sourceIds.some((sourceId, index) => !current.some((source) => source.id === sourceId && source.metadata?.status !== "loading" && source.metadata?.status !== "error" && (source.metadata?.storageKey || source.metadata?.content) === job.sourceVersions?.[index]))) return current;
                    return current.map((node) => node.id === id ? { ...node, ...size, metadata: { ...node.metadata, ...metadata } } : node);
                });
            };
            update({ videoMerge: { ...sourceMetadata, stage: "processing" } });
            void (async () => {
                try {
                    const { mergeCanvasVideos } = await import("@/lib/canvas/canvas-video-merge");
                    job.controller.signal.throwIfAborted();
                    const blob = await mergeCanvasVideos(sources as CanvasNodeData[], job.controller.signal, (progress) => update({ videoMerge: { ...sourceMetadata, stage: "processing", progress } }));
                    if (!active()) return;
                    update({ videoMerge: { ...sourceMetadata, stage: "saving", progress: 100 } });
                    const uploaded = await uploadMediaFile(blob, "video");
                    job.savedKey = uploaded.storageKey;
                    if (!active()) { discardUncommittedMedia(job, graph.current.nodes); return; }
                    update({ ...videoMetadata(uploaded), videoMerge: sourceMetadata }, fitNodeSize(uploaded.width || result.width, uploaded.height || result.height, 420, 420));
                } catch (error) {
                    discardUncommittedMedia(job, graph.current.nodes);
                    if (active()) update({ status: "error", errorDetails: error instanceof Error ? error.message : t("canvas.videoMerge.failed") });
                } finally {
                    if (!active() && jobs.current.get(id) === job) {
                        job.controller.abort();
                        discardUncommittedMedia(job, graph.current.nodes);
                        jobs.current.delete(id);
                    }
                }
            })();
        }
    }, [connections, nodes, projectId, projectLoaded, setNodes, stop, t]);

    // 重复落线不会产生新连线，合并监听因此收不到事件；链路尚无结果时按用户当次拖线意图补建一次。
    const requestChainMerge = useCallback((fromNodeId: string, toNodeId: string) => {
        const { nodes: currentNodes, connections: currentConnections } = graph.current;
        let chain: CanvasNodeData[];
        try {
            chain = getVideoMergeChain(currentNodes, currentConnections, { id: "", fromNodeId, toNodeId });
        } catch {
            message.warning(t("canvas.videoMerge.branch"));
            return;
        }
        if (chain.length < 2) return;
        const signature = chain.map((node) => node.id).join("\0");
        if (currentNodes.some((node) => node.metadata?.videoMerge?.sourceNodeIds.join("\0") === signature)) return;
        const result = buildMergeResult(chain, currentNodes.filter((node) => node.type !== CanvasNodeType.Group), t);
        jobs.current.set(result.id, { controller: new AbortController(), sourceIds: result.metadata!.videoMerge!.sourceNodeIds, phase: "pending" });
        setNodes((current) => {
            if (current.some((node) => node.metadata?.videoMerge?.sourceNodeIds.join("\0") === signature)) return current;
            return result.metadata!.videoMerge!.sourceNodeIds.every((id) => current.some((node) => node.id === id && node.type === CanvasNodeType.Video)) ? [...current, result] : current;
        });
    }, [message, setNodes, t]);

    return { retryVideoMerge: retry, cancelVideoMerge: stop, requestChainMerge };
}
