type ConfigToken = { type: "text"; value: string } | { type: "reference"; value: string; nodeId: string };

export function formatConfigReference(nodeId: string) {
    return "@[node:" + nodeId.replace(/[\\\]]/g, "\\$&") + "]";
}

const nodeReferencePattern = String.raw`@\[node:((?:\\[\s\S]|[^\\\]])+)\]`;

function decodeNodeId(value: string) {
    return value.replace(/\\([\\\]])/g, "$1");
}

export function getComposerImageLabels(value: string) {
    const labels = new Map<string, string>();
    const pattern = new RegExp(String.raw`^[ \t]*@\[(图片\d+)\][ \t]*=[ \t]*` + nodeReferencePattern, "gm");
    for (const match of value.matchAll(pattern)) labels.set(match[1], decodeNodeId(match[2]));
    return labels;
}

export function parseComposerTokens(value: string): ConfigToken[] {
    const labels = getComposerImageLabels(value);
    const tokens: ConfigToken[] = [];
    let start = 0;
    const pattern = new RegExp(nodeReferencePattern + String.raw`|@\[(图片\d+)\]|@(图片\d+)(?!\d)`, "g");
    for (const match of value.matchAll(pattern)) {
        const index = match.index!;
        const isDeclaration = match[2] && /^[ \t]*=/.test(value.slice(index + match[0].length)) &&
            !value.slice(value.lastIndexOf("\n", index - 1) + 1, index).trim();
        const nodeId = match[1] ? decodeNodeId(match[1]) : !isDeclaration ? labels.get(match[2] || match[3]) : undefined;
        if (!nodeId) continue;
        if (index > start) tokens.push({ type: "text", value: value.slice(start, index) });
        tokens.push({ type: "reference", value: match[0], nodeId });
        start = index + match[0].length;
    }
    if (start < value.length) tokens.push({ type: "text", value: value.slice(start) });
    return tokens;
}

export function removeComposerReferences(value: string, nodeIds: ReadonlySet<string>) {
    const labels = getComposerImageLabels(value);
    if (!nodeIds.size) return value;
    const removedAliases = new Set([...labels].flatMap(([label, id]) => nodeIds.has(id) ? [label] : []));
    const withoutRows = value.replace(/^[ \t]*@\[(图片\d+)\][ \t]*=[^\r\n]*(?:\r?\n|$)/gm, (row, label: string) => {
        return removedAliases.has(label) ? "" : row;
    });
    return parseComposerTokens(withoutRows).filter((token) => token.type !== "reference" || !nodeIds.has(token.nodeId))
        .map((token) => token.value).join("").replace(/@\[(图片\d+)\]|@(图片\d+)(?!\d)/g, (marker, bracketed, plain) =>
            removedAliases.has(bracketed || plain) ? "" : marker);
}
