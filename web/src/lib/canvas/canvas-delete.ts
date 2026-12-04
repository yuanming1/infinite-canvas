import { removeCanvasConfigReferences, removeUnusedCanvasConfigAutoReferences, stripCanvasAutoReferenceMarkers } from "./canvas-auto-reference";
import { getNodeDefinition } from "./node-registry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function removeCanvasTextReferences(node: CanvasNodeData, ids: Set<string>) {
    if (node.type !== CanvasNodeType.Text || !node.metadata?.autoReferences?.some((id) => ids.has(id))) return node;
    const labels = [...ids].flatMap((id) => node.metadata?.autoReferenceLabels?.[id] ? [`@[${node.metadata.autoReferenceLabels[id]}]`] : []);
    const markers = node.metadata.autoReferenceMarkers?.filter((marker) => labels.includes(marker)) || [];
    return {
        ...node,
        metadata: {
            ...node.metadata,
            content: stripCanvasAutoReferenceMarkers(node.metadata.content || "", markers),
            texts: node.metadata.texts?.map((text) => ({ ...text, content: stripCanvasAutoReferenceMarkers(text.content, markers) })),
            autoReferences: node.metadata.autoReferences.filter((id) => !ids.has(id)),
            autoReferenceLabels: Object.fromEntries(Object.entries(node.metadata.autoReferenceLabels || {}).filter(([id]) => !ids.has(id))),
            autoReferenceMarkers: node.metadata.autoReferenceMarkers?.filter((marker) => !markers.includes(marker)),
        },
    };
}

export function removeCanvasNodes<T extends { nodes: CanvasNodeData[]; connections: CanvasConnection[]; selectedNodeIds?: string[] }>(snapshot: T, ids: Set<string>): T {
    if (!ids.size) return snapshot;
    const removed = [...ids];
    return {
        ...snapshot,
        nodes: snapshot.nodes.filter((node) => !ids.has(node.id)).map((node) => {
            let next = removeCanvasConfigReferences(node, removed);
            next = removeCanvasTextReferences(next, ids);
            return next.metadata?.groupId && ids.has(next.metadata.groupId) ? { ...next, metadata: { ...next.metadata, groupId: undefined } } : next;
        }),
        connections: snapshot.connections.filter((connection) => !ids.has(connection.fromNodeId) && !ids.has(connection.toNodeId)),
        ...(snapshot.selectedNodeIds ? { selectedNodeIds: snapshot.selectedNodeIds.filter((id) => !ids.has(id)) } : {}),
    };
}

export function normalizeCanvasReferenceBindings<T extends { nodes: CanvasNodeData[]; connections: CanvasConnection[] }>(snapshot: T): T {
    const imageIds = new Set(
        snapshot.nodes
            .filter((node) => node.type === CanvasNodeType.Image || getNodeDefinition(node.type)?.resource?.(node)?.kind === "image")
            .filter((node) => Boolean(node.metadata?.content || getNodeDefinition(node.type)?.resource?.(node)?.url))
            .map((node) => node.id),
    );
    return {
        ...snapshot,
        nodes: snapshot.nodes.map((original) => {
            const node = removeUnusedCanvasConfigAutoReferences(original);
            const staleIds = new Set((node.metadata?.autoReferences || []).filter((id) => !imageIds.has(id)));
            if (!staleIds.size) return node;
            return removeCanvasTextReferences(removeCanvasConfigReferences(node, [...staleIds]), staleIds);
        }),
    };
}
