import { useCallback, useEffect, useMemo, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import i18n from "@/i18n";
import { useAgentStore } from "@/stores/use-agent-store";
import { applyCanvasAgentOps, type CanvasAgentOp, type CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasConnection, CanvasNodeData, ContextMenuState, ViewportTransform } from "@/types/canvas";
import { removeCanvasNodes } from "@/lib/canvas/canvas-delete";

type GenerateNodeRef = MutableRefObject<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => Promise<void>) | null>;

type AgentBridgeParams = {
    projectId: string;
    title: string | undefined;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    selectedNodeIds: Set<string>;
    viewport: ViewportTransform;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    viewportRef: MutableRefObject<ViewportTransform>;
    generateNodeRef: GenerateNodeRef;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setViewport: Dispatch<SetStateAction<ViewportTransform>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    permanentlyDeletedNodeIdsRef: MutableRefObject<Set<string>>;
    onDeleteNodes: (ids: Set<string>) => void;
};

/**
 * Bridge between the canvas and local Agent: publish the current snapshot and apply/undo capabilities
 * to the Agent store for the local Codex panel. All members except applyAgentOps are internal.
 */
export function useAgentBridge(params: AgentBridgeParams) {
    const { projectId, title, nodes, connections, selectedNodeIds, viewport, nodesRef, connectionsRef, selectedNodeIdsRef, viewportRef, generateNodeRef, setNodes, setConnections, setSelectedNodeIds, setSelectedConnectionId, setViewport, setContextMenu, permanentlyDeletedNodeIdsRef, onDeleteNodes } =
        params;
    const setAgentCanvasContext = useAgentStore((state) => state.setCanvasContext);
    const [agentUndoSnapshot, setAgentUndoSnapshot] = useState<CanvasAgentSnapshot | null>(null);
    const projectTitle = title || i18n.t("canvas.project.untitled");

    const agentSnapshot = useMemo<CanvasAgentSnapshot>(() => ({ projectId, title: projectTitle, nodes, connections, selectedNodeIds: Array.from(selectedNodeIds), viewport }), [connections, projectTitle, nodes, projectId, selectedNodeIds, viewport]);
    const applyAgentOps = useCallback(
        (ops?: CanvasAgentOp[]) => {
            const safeOps = Array.isArray(ops) ? ops.filter((op) => op?.type) : [];
            const before = { projectId, title: projectTitle, nodes: nodesRef.current, connections: connectionsRef.current, selectedNodeIds: Array.from(selectedNodeIdsRef.current), viewport: viewportRef.current };
            const generationOps = safeOps.filter((op): op is Extract<CanvasAgentOp, { type: "run_generation" }> => op.type === "run_generation" && Boolean(op.nodeId));
            const applied = applyCanvasAgentOps(
                before,
                safeOps.filter((op) => op.type !== "run_generation"),
            );
            const remainingIds = new Set(applied.nodes.map((node) => node.id));
            const deleted = new Set(safeOps.some((op) => op.type === "delete_node") ? before.nodes.filter((node) => !remainingIds.has(node.id)).map((node) => node.id) : []);
            const next = removeCanvasNodes(applied, new Set([...permanentlyDeletedNodeIdsRef.current, ...deleted]));
            nodesRef.current = next.nodes;
            connectionsRef.current = next.connections;
            selectedNodeIdsRef.current = new Set(next.selectedNodeIds);
            viewportRef.current = next.viewport;
            if (deleted.size) onDeleteNodes(deleted);
            setAgentUndoSnapshot(removeCanvasNodes(before, permanentlyDeletedNodeIdsRef.current));
            setNodes(next.nodes);
            setConnections(next.connections);
            setSelectedNodeIds(new Set(next.selectedNodeIds));
            setSelectedConnectionId(null);
            setViewport(next.viewport);
            setContextMenu(null);
            if (generationOps.length) {
                queueMicrotask(() =>
                    generationOps.forEach((op) => {
                        const target = nodesRef.current.find((node) => node.id === op.nodeId);
                        const prompt = op.prompt?.trim() ? op.prompt : (target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                        void generateNodeRef.current?.(op.nodeId, op.mode || target?.metadata?.generationMode || "image", prompt);
                    }),
                );
            }
            return { ...next, projectId, title: projectTitle };
        },
        [onDeleteNodes, projectTitle, projectId],
    );
    const undoAgentOps = useCallback(() => {
        if (!agentUndoSnapshot) return null;
        const snapshot = removeCanvasNodes(agentUndoSnapshot, permanentlyDeletedNodeIdsRef.current);
        nodesRef.current = snapshot.nodes;
        connectionsRef.current = snapshot.connections;
        selectedNodeIdsRef.current = new Set(snapshot.selectedNodeIds);
        viewportRef.current = snapshot.viewport;
        setNodes(snapshot.nodes);
        setConnections(snapshot.connections);
        setSelectedNodeIds(new Set(snapshot.selectedNodeIds));
        setSelectedConnectionId(null);
        setViewport(snapshot.viewport);
        setContextMenu(null);
        setAgentUndoSnapshot(null);
        return { ...snapshot, projectId, title: projectTitle };
    }, [agentUndoSnapshot, projectTitle, projectId]);

    useEffect(() => { setAgentUndoSnapshot(null); }, [projectId]);

    useEffect(() => {
        if (agentUndoSnapshot?.nodes.some((node) => permanentlyDeletedNodeIdsRef.current.has(node.id))) {
            setAgentUndoSnapshot(removeCanvasNodes(agentUndoSnapshot, permanentlyDeletedNodeIdsRef.current));
        }
    }, [agentUndoSnapshot, nodes, permanentlyDeletedNodeIdsRef]);

    useEffect(() => {
        // Temporary read-only drag diagnostics; never written into canvas state.
        const createDebugSnapshot = () => {
        const dragId = "video-merge-TxuOVQymCuhSvp_jJ_H7V";
        const rectOf = (element: Element | null) => {
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        };
        const nodeElement = document.querySelector(`[data-node-id="${dragId}"]`);
        const grip = document.querySelector(`[data-node-drag-handle="${dragId}"]`);
        const gripRect = rectOf(grip);
        const hits = gripRect ? document.elementsFromPoint(gripRect.x + gripRect.width / 2, gripRect.y + gripRect.height / 2).map((element) => `${element.tagName}.${String(element.className)} node=${element.closest("[data-node-id]")?.getAttribute("data-node-id") || ""}`) : [];
        const diagnostic = { node: rectOf(nodeElement), grip: { rect: gripRect, hits, style: grip ? { display: getComputedStyle(grip).display, visibility: getComputedStyle(grip).visibility, pointerEvents: getComputedStyle(grip).pointerEvents, opacity: getComputedStyle(grip).opacity } : null }, screen: { width: innerWidth, height: innerHeight, ratio: devicePixelRatio, scale: visualViewport?.scale }, ancestors: nodeElement ? Array.from((function* () { let element = nodeElement.parentElement; while (element) { yield element; element = element.parentElement; } })()).map((element) => ({ tag: element.tagName, className: String(element.className), overflow: getComputedStyle(element).overflow, scroll: [element.scrollLeft, element.scrollTop], rect: rectOf(element) })) : [], events: (window as any).__canvasDragTrace || null };
        return { ...agentSnapshot, nodes: agentSnapshot.nodes.map((node) => node.id === dragId ? { ...node, metadata: { ...node.metadata, __dragDebug: diagnostic } } : node) };
        };
        const publish = () => setAgentCanvasContext({ snapshot: createDebugSnapshot(), applyOps: applyAgentOps, undoOps: undoAgentOps, canUndo: Boolean(agentUndoSnapshot) });
        const traceEvent = (event: Event) => {
            const mouse = event as MouseEvent & { pointerType?: string };
            const target = event.target instanceof Element ? event.target : null;
            const nodeId = target?.closest("[data-node-id]")?.getAttribute("data-node-id");
            const trace = (window as any).__canvasDragTrace ||= { events: [], starts: [], moves: 0, ends: [] };
            if (event.type.endsWith("down")) trace.active = nodeId === "video-merge-TxuOVQymCuhSvp_jJ_H7V";
            if (!trace.active && nodeId !== "video-merge-TxuOVQymCuhSvp_jJ_H7V") return;
            const record = { event: event.type, point: [mouse.clientX, mouse.clientY], target: [target?.tagName, Boolean(target?.closest("[data-node-drag-handle]"))], state: [mouse.button, mouse.buttons, mouse.ctrlKey, mouse.shiftKey, mouse.metaKey], pointer: mouse.pointerType || "" };
            const move = event.type.endsWith("move") ? trace.events.findIndex((item: { event: string }) => item.event === event.type) : -1;
            if (move >= 0) trace.events[move] = record;
            else trace.events.push(record);
            if (event.type.endsWith("up")) { trace.active = false; setTimeout(publish, 0); }
        };
        const events = ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup"];
        events.forEach((event) => window.addEventListener(event, traceEvent, true));
        publish();
        return () => { events.forEach((event) => window.removeEventListener(event, traceEvent, true)); setAgentCanvasContext(null); };
    }, [agentSnapshot, applyAgentOps, agentUndoSnapshot, setAgentCanvasContext, undoAgentOps]);

    return { applyAgentOps };
}
