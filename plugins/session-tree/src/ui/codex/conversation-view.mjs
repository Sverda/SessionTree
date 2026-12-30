/** UI policy only: preserve the complete generic index and its original parent links. */
export function conversationIndex(index) {
  const nodes = index.nodes.filter(node => !node.subagent);
  if (nodes.length === index.nodes.length) return index;
  const visible = new Set(nodes.map(node => node.id));
  return { ...index, nodes, issues: index.issues.filter(issue => !issue.id || visible.has(issue.id)) };
}

/** Skip archived cards while keeping visible forks under their nearest visible ancestor. */
export function withoutArchived(index) {
  const parents = new Map();
  for (const node of index.nodes) if (node.archived) parents.set(node.id, node.parentId);
  if (!parents.size) return index;

  const nodes = index.nodes.filter(node => !node.archived).map(node => {
    if (!parents.has(node.parentId)) return node;
    let parentId = node.parentId;
    const skipped = new Set();
    while (parents.has(parentId) && !skipped.has(parentId)) {
      skipped.add(parentId);
      parentId = parents.get(parentId);
    }
    if (skipped.has(parentId)) parentId = null;
    // Resolve shared chains once, even when many forks have the same archived parent.
    for (const id of skipped) parents.set(id, parentId);
    return { ...node, parentId };
  });
  const currentId = parents.has(index.currentId) ? undefined : index.currentId;
  return { ...index, nodes, currentId };
}

/** Count the whole family, regardless of search or collapsed branches. */
export function panelProgress(panel) {
  let count = 0, pending = 0;
  for (const node of panel.index.nodes) {
    if (node.missing || node.subagent) continue;
    count++;
    if (node.previewPending) pending++;
  }
  return { count, pending: panel.mode === 'choose' ? 0 : pending };
}

export function messagePreviewLines(node, t) {
  return ['user', 'assistant'].map(role => {
    const stored = node.latestMessages?.[role];
    // Old saved indexes can still supply their one known role until refreshed.
    const text = typeof stored === 'string' && stored.trim() ? stored :
      node.latestMessage?.role === role && typeof node.latestMessage.text === 'string' ? node.latestMessage.text : null;
    const label = role === 'user' ? t ? t('user') : '用户' : 'Codex';
    const state = node.previewStatus?.[role];
    const fallback = state === 'limited' ? '未读到较早消息' : state === 'unavailable' ? '消息暂不可读' :
      state === 'empty' ? '尚无消息' : '暂无可读消息';
    const preview = node.missing ? t ? t('none') : '来源会话不可用' : text || (t ? t('none') : fallback);
    return label + (t && !t.locale.startsWith('zh') ? ': ' : '：') + preview;
  });
}
