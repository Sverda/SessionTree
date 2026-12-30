# SessionTree privacy information

Last updated: 2026-12-30

[Sverda](https://github.com/Sverda) maintains this independent Desktop fork of SessionTree by ether-zhang.

## Local conversation data

SessionTree runs as a local MCP process. It reads Codex conversation files and local metadata to identify conversation IDs, titles, source and fork relationships, timestamps, workspace paths, archive state, and recent user and Codex message excerpts.

The plugin stores an index containing this metadata and excerpts in its own data directory. The installed package uses the host-provided plugin data directory. Source development can use an explicitly selected data directory. An assistant-requested compatibility view can also create a small local .sessiontree shortcut in that directory.

Browsing leaves conversations unchanged. The panel can ask Codex to move a thread to a section or to archive, restore or permanently delete a thread. Archive, restore and delete require confirmation. Codex can also affect spawned agent threads. Subagent conversations are hidden from the normal graph, but their metadata can be present in the local index and can be requested through the advanced search tool.

When the host allows local storage, the panel remembers whether to hide archived conversations as a single boolean preference. Filtering leaves the local index and conversations unchanged.

While a tree is visible, the panel reads the latest turn status and timestamps for its local conversations. It also checks the session file modification time for long-running turns. These checks do not request model generation or store a separate activity log.

The group editor lists local root titles and projects. Group names and root conversation IDs are stored locally in `groups.json` in the plugin data directory. Removing a group leaves all conversations in place.

## Optional summaries and title suggestions

Choosing **Rename thread** immediately requests a title suggestion. This and explicit summary generation or refresh send the selected title and a bounded sample of user and assistant messages to Codex via your signed-in ChatGPT account. Title proposals stay in memory. Only saving the edited or proposed title changes the conversation name in Codex. The request uses an ephemeral thread without tools. Normal OpenAI service and account policies still apply. The model may miss details, particularly in long sessions. The plugin keeps the first three and latest fifteen eligible message excerpts, up to 1,200 characters each, from the first 128 MiB of decoded history. It excludes tool outputs and analysis records. Visible messages themselves can include sensitive information.

Summaries are saved as plain text in JSON files in the plugin data directory and are included in panel search. The summary dialog lets you remove a saved summary. Deleting a conversation in the panel also attempts to remove its summary. Deletions outside the plugin may leave cached summaries and indexes.

## Network and host processing

The production plugin contains no standalone network service, analytics, advertising, or external translation integration. It does not send conversation data to a service operated by the maintainer.

The panel communicates with the Codex host using MCP Apps messages. When a user explicitly asks the assistant to search sessions or display the tree, tool results such as conversation titles, IDs, paths, and counts are returned to that host. The host may process those results under its own settings and privacy terms. Local execution does not mean that every host interaction is exempt from the host's data processing.

Downloading the plugin or its source involves GitHub. Codex and GitHub remain separate services with their own data practices.

## Retention and deletion

The index remains in the selected plugin data directory until it is replaced by an index refresh or removed by the user or host. Uninstalling the plugin should not be assumed to erase all cached data.

To remove the cache, stop the plugin and delete its own data directory using the host's data-management controls or the directory you explicitly selected for development. Do not delete the Codex conversation directory. Removing the cache does not remove original conversations.

## Support

The maintainer receives only information users voluntarily post to the public GitHub issue tracker or other GitHub interactions. Do not post private conversations, credentials, or personal information. GitHub controls retention and removal of content hosted on its service.

For questions about these practices, use the [support page](../README.md#support).
