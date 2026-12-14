import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";

/** Return the complete, unambiguous video chain containing the new connection. */
export function getVideoMergeChain(nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[], connection: CanvasConnection): CanvasNodeData[] {
    const videos = new Map(nodes.filter((node) => node.type === CanvasNodeType.Video).map((node) => [node.id, node]));
    if (!videos.has(connection.fromNodeId) || !videos.has(connection.toNodeId)) return [];

    const incoming = new Map<string, Set<string>>();
    const outgoing = new Map<string, Set<string>>();
    for (const { fromNodeId, toNodeId } of [...connections, connection]) {
        if (!videos.has(fromNodeId) || !videos.has(toNodeId)) continue;
        if (!incoming.has(toNodeId)) incoming.set(toNodeId, new Set());
        if (!outgoing.has(fromNodeId)) outgoing.set(fromNodeId, new Set());
        incoming.get(toNodeId)!.add(fromNodeId);
        outgoing.get(fromNodeId)!.add(toNodeId);
    }

    const checkBranch = (id: string) => {
        if ((incoming.get(id)?.size || 0) > 1 || (outgoing.get(id)?.size || 0) > 1) throw new Error("branch");
    };
    const visited = new Set<string>();
    let current = connection.fromNodeId;
    while (true) {
        checkBranch(current);
        if (visited.has(current)) throw new Error("cycle");
        visited.add(current);
        const previous = incoming.get(current)?.values().next().value;
        if (previous === undefined) break;
        current = previous;
    }

    visited.clear();
    const result: CanvasNodeData[] = [];
    let next: string | undefined = current;
    while (next !== undefined) {
        checkBranch(next);
        if (visited.has(next)) throw new Error("cycle");
        visited.add(next);
        result.push(videos.get(next)!);
        next = outgoing.get(next)?.values().next().value;
    }
    return result;
}
