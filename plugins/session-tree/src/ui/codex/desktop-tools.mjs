import { GROUP_NAME_LIMIT } from './conversation-view.mjs';

// Native-only. No action is exposed to the assistant as a model tool.
const id = { type: 'string', maxLength: 36, pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' };
const ticket = { type: 'string', maxLength: 64 };
function action(name, title, extra = {}, annotations = {}) {
  const properties = { current_thread_id: id, target_id: id, ...extra };
  return {
    name: 'session_tree_' + name, title, description: title + '. Only for the SessionTree panel.',
    inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, ...annotations },
    _meta: { ui: { visibility: ['app'] } },
  };
}

export const desktopTools = [
  action('summarize', 'Generate a local thread summary using ChatGPT', { polish: { type: 'boolean' } }, { openWorldHint: true }),
  action('summary_status', 'Check the summary job', {}, { readOnlyHint: true }),
  action('clear_summary', 'Remove only the local summary'),
  action('activity', 'Check the latest turn status in the visible trees', {}, { readOnlyHint: true }),
  action('suggest_title', 'Suggest a thread title using ChatGPT', { polish: { type: 'boolean' } }, { openWorldHint: true }),
  action('title_status', 'Check the title suggestion', {}, { readOnlyHint: true }),
  action('rename', 'Save the accepted Codex thread title', {
    title: { type: 'string', minLength: 1, maxLength: 160 }, expected_title: { type: 'string', maxLength: 240 },
  }),
  action('group_options', 'List local trees available to group', {}, { readOnlyHint: true }),
  action('save_group', 'Update local links between trees', {
    name: { type: 'string', maxLength: GROUP_NAME_LIMIT }, roots: { type: 'array', items: id }, version: ticket,
  }),
  action('sections', 'List Codex sidebar sections', {}, { readOnlyHint: true }),
  action('move', 'Move the selected thread to a Codex section', { section: { type: 'string', maxLength: 36 } }),
  action('prepare', 'Preview a thread management action', { action: { type: 'string', maxLength: 12 } }, { readOnlyHint: true }),
  action('archive', 'Archive the confirmed Codex thread', { ticket }),
  action('restore', 'Restore the confirmed Codex thread', { ticket }),
  action('delete', 'Permanently delete the confirmed Codex thread', { ticket }, { destructiveHint: true }),
];
