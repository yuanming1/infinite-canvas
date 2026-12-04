import { expect, test } from "bun:test";

import { getVideoMergeChain } from "../src/lib/canvas/canvas-video-chain";
import { normalizeConnection } from "../src/lib/canvas/canvas-node-geometry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../src/types/canvas";

function video(id: string): CanvasNodeData {
    return { id, title: id, type: CanvasNodeType.Video, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: `blob:${id}` } };
}

function edge(fromNodeId: string, toNodeId: string): CanvasConnection {
    return { id: `${fromNodeId}-${toNodeId}`, fromNodeId, toNodeId };
}

const ids = (nodes: CanvasNodeData[]) => nodes.map(({ id }) => id);

test("a video connection orders both original source nodes", () => {
    const nodes = [video("A"), video("B")];
    const connection = edge("A", "B");
    const result = getVideoMergeChain(nodes, [connection], connection);
    expect(ids(result)).toEqual(["A", "B"]);
    expect(result[0]).toBe(nodes[0]);
    expect(result[1]).toBe(nodes[1]);
});

test("extending the tail returns the complete A to B to C chain", () => {
    const connection = edge("B", "C");
    expect(ids(getVideoMergeChain([video("A"), video("B"), video("C")], [edge("A", "B"), connection], connection))).toEqual(["A", "B", "C"]);
});

test("a new connection is included before it has reached the stored graph", () => {
    expect(ids(getVideoMergeChain([video("A"), video("B"), video("C")], [edge("A", "B")], edge("B", "C")))).toEqual(["A", "B", "C"]);
});

test("connecting a new head and joining two existing chains include both sides", () => {
    const nodes = [video("D"), video("C"), video("B"), video("A")];
    expect(ids(getVideoMergeChain(nodes, [edge("B", "C"), edge("C", "D")], edge("A", "B")))).toEqual(["A", "B", "C", "D"]);
    expect(ids(getVideoMergeChain(nodes, [edge("A", "B"), edge("C", "D")], edge("B", "C")))).toEqual(["A", "B", "C", "D"]);
});

test("arrow direction determines order independently of node and connection array order or geometry", () => {
    const nodes = [video("B"), video("C"), video("A")];
    nodes[0].position = { x: 900, y: -20 };
    nodes[1].position = { x: -100, y: 700 };
    expect(ids(getVideoMergeChain(nodes, [edge("B", "C"), edge("A", "B")], edge("A", "B")))).toEqual(["A", "B", "C"]);
});

test("dragging either video handle produces the same A to B arrow and merge order", () => {
    const nodes = [video("B"), video("A")];
    const forward = normalizeConnection("A", "B", nodes, "source");
    const reverseDrag = normalizeConnection("B", "A", nodes, "target");
    expect(forward).toEqual({ fromNodeId: "A", toNodeId: "B" });
    expect(reverseDrag).toEqual(forward);
    expect(ids(getVideoMergeChain(nodes, [], { id: "reverse-drag", ...reverseDrag! }))).toEqual(["A", "B"]);
});

test("video handle normalization leaves existing config-reference connection semantics unchanged", () => {
    const nodes = [video("A"), { ...video("config"), type: CanvasNodeType.Config }];
    expect(normalizeConnection("A", "config", nodes, "target")).toEqual({ fromNodeId: "A", toNodeId: "config" });
    expect(normalizeConnection("config", "A", nodes, "target")).toEqual({ fromNodeId: "A", toNodeId: "config" });
});

test("non-video and absent endpoints do not start a merge", () => {
    const config = { ...video("config"), type: CanvasNodeType.Config };
    const nodes = [video("A"), config];
    expect(getVideoMergeChain(nodes, [], edge("A", "config"))).toEqual([]);
    expect(getVideoMergeChain(nodes, [], edge("config", "A"))).toEqual([]);
    expect(getVideoMergeChain(nodes, [], edge("A", "missing"))).toEqual([]);
});

test("configuration references and video edges outside this component are ignored", () => {
    const nodes = [video("A"), video("B"), video("X"), video("Y"), video("Z"), { ...video("config"), type: CanvasNodeType.Config }];
    const connections = [edge("A", "config"), edge("B", "config"), edge("config", "A"), edge("X", "Y"), edge("X", "Z")];
    expect(ids(getVideoMergeChain(nodes, connections, edge("A", "B")))).toEqual(["A", "B"]);
});

test("duplicate directed edges do not count as branches", () => {
    const connection = edge("A", "B");
    const duplicate = { ...connection, id: "duplicate" };
    expect(ids(getVideoMergeChain([video("A"), video("B")], [connection, duplicate], connection))).toEqual(["A", "B"]);
});

test("outgoing branches anywhere along the connected chain reject ambiguous order", () => {
    const nodes = [video("A"), video("B"), video("C"), video("D"), video("E")];
    expect(() => getVideoMergeChain(nodes, [edge("A", "B"), edge("A", "D")], edge("B", "C"))).toThrow("branch");
    expect(() => getVideoMergeChain(nodes, [edge("B", "C"), edge("C", "D"), edge("C", "E")], edge("A", "B"))).toThrow("branch");
});

test("multiple incoming video connections reject ambiguous order", () => {
    const nodes = [video("A"), video("B"), video("C"), video("D")];
    expect(() => getVideoMergeChain(nodes, [edge("A", "C")], edge("B", "C"))).toThrow("branch");
    expect(() => getVideoMergeChain(nodes, [edge("A", "B"), edge("D", "B")], edge("B", "C"))).toThrow("branch");
});

test("a cycle and a self-loop reject without returning duplicate videos", () => {
    const nodes = [video("A"), video("B"), video("C")];
    expect(() => getVideoMergeChain(nodes, [edge("A", "B"), edge("B", "C")], edge("C", "A"))).toThrow("cycle");
    expect(() => getVideoMergeChain(nodes, [], edge("A", "A"))).toThrow("cycle");
});

test("building a merge chain does not modify nodes, metadata, positions or connections", () => {
    const nodes = [video("C"), video("B"), video("A")];
    const connections = [edge("A", "B")];
    const beforeNodes = structuredClone(nodes);
    const beforeConnections = structuredClone(connections);
    expect(ids(getVideoMergeChain(nodes, connections, edge("B", "C")))).toEqual(["A", "B", "C"]);
    expect(nodes).toEqual(beforeNodes);
    expect(connections).toEqual(beforeConnections);
});
