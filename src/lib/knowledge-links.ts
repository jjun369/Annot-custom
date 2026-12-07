export type KnowledgeLinkKind = 'topic' | 'note';

const LINK_ID = /^[a-zA-Z0-9_-]{1,200}$/;
const LINK = /\[\[(topic|note):([a-zA-Z0-9_-]{1,200})(?:\|([^\]\r\n]{1,200}))?\]\]/g;

export function knowledgeLinkMarker(kind: KnowledgeLinkKind, id: string): string | undefined {
  return LINK_ID.test(id) ? `${kind}:${id}` : undefined;
}

export function knowledgeLinkHref(kind: KnowledgeLinkKind, id: string): string {
  return `/knowledge?${kind}=${encodeURIComponent(id)}`;
}

type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  url?: string;
};

/** Links are resolved from explicit IDs in the rendered tree only. */
export function remarkKnowledgeLinks(options: { titles: ReadonlyMap<string, string> }) {
  return (root: MarkdownNode): void => {
    function visit(parent: MarkdownNode) {
      if (!parent.children || parent.type === 'link' || parent.type === 'linkReference') return;
      parent.children = parent.children.flatMap((node) => {
        if (node.type !== 'text' || !node.value) {
          visit(node);
          return [node];
        }
        const parts: MarkdownNode[] = [];
        let offset = 0;
        for (const match of node.value.matchAll(LINK)) {
          const [raw, kind, id, label] = match;
          if (match.index > offset) parts.push({ type: 'text', value: node.value.slice(offset, match.index) });
          const title = options.titles.get(`${kind}:${id}`);
          parts.push(title === undefined
            ? { type: 'text', value: `${label ?? raw} (연결 없음)` }
            : { type: 'link', url: knowledgeLinkHref(kind as KnowledgeLinkKind, id), children: [{ type: 'text', value: label ?? title }] });
          offset = match.index + raw.length;
        }
        if (!offset) return [node];
        if (offset < node.value.length) parts.push({ type: 'text', value: node.value.slice(offset) });
        return parts;
      });
    }
    visit(root);
  };
}
