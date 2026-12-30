# SessionTree Desktop

A Windows x64 fork of [SessionTree by ether-zhang](https://github.com/ether-zhang/SessionTree) for browsing local Codex conversations, based on the 0.7.1 native backend. The desktop panel follows the host language and theme. Its dark canvas uses `#101112`.

## Explore a conversation

Open **New tab → More tools → Session Tree** from a conversation.

- In a pane up to 720 px wide, browse an indented list. Use the chevrons to fold branches and scroll to see more conversations.
- Widen the pane for a map. The initial view fits the family when it stays readable. Use the toolbar to zoom, fit the tree or return to the current conversation.
- Search in either view. Matching conversations keep their visible ancestors for context. Select a conversation to open it.
- Use **Hide archived chats** beside the search box to filter the map, list and conversation picker. Visible forks stay under their nearest visible ancestor or become top-level cards. Select **Show archived chats** to see archived conversations again and restore them from the menu.

Large trees load in batches. Titles and links appear first. The progress bar respects the archive filter and includes folded branches. A spinner marks previews still being read. Saved summaries remain visible and loading pauses while the panel is hidden.

The plugin maintains a separate local index. It uses the parent links recorded by Codex. Cloud-only conversations and remote workspaces are outside its scope.

## Work status

A green border around the entire card and a **Working** badge mark an in-progress Codex turn in both views. The panel checks the latest local turn status every four seconds while visible. Completed, interrupted and failed turns lose both indicators. An open turn with no recent start or session file activity for 15 minutes shows **No signal**. This can happen when Codex is waiting for input or a session ended unexpectedly. A question mark beside the tree controls indicates that status data is unavailable.

## Tree groups

Choose **Group trees** above the map or list, select another tree and click **Save**. The current tree stays selected. Leave the name blank to use the current tree’s root conversation title (up to 80 characters), or enter your own name.

Open a conversation in any member tree to see all of them together. Select the group name to rename it, add or remove trees or choose **Ungroup trees**. Each tree belongs to at most one group. Groups are local to SessionTree and preserve Codex parent links and sidebar sections.

## Summaries and thread actions

Choose **… → Rename thread** to request a title suggestion immediately. This uses your ChatGPT plan allowance. You can edit the proposal or enter a title while waiting. A late response leaves your text intact. Only **Save** changes the title in Codex. Cancel discards the proposal. Manual renaming also works if a suggestion fails.

Choose **Summarize** on a card to generate a short summary using the ChatGPT account signed into Codex. Each generation or manual refresh uses your plan allowance. The panel saves the result locally, includes it in search, and flags changes in recent message previews. Open the saved summary to read the full text, regenerate it or remove only that summary. Opening the tree never requests generation.

Right-click a conversation or select **…** to move it to a sidebar section, including **Pinned**, or to remove it from its section. The menu also offers archive, restore and permanent deletion. Review the conversation name before confirming. Codex may also archive or delete spawned agent threads. A running conversation may need to finish before Codex can change it. Other open clients may require a refresh.

These actions use the installed Codex app-server protocol, including experimental features. They require a compatible recent Windows desktop runtime. If the runtime is outside the desktop installation, set the plugin process environment variable `SESSION_TREE_CODEX_BIN` to an absolute path to the trusted Codex executable. Generating summaries and title suggestions requires an isolated ephemeral session and a ChatGPT login. It does not fall back to API-key billing.

## Install on Windows

Download the `session-tree-windows-x64` artifact from a successful [native build](https://github.com/Sverda/SessionTree/actions/workflows/native-package.yml). Extract the inner **marketplace** ZIP into a permanent folder. Keep the hidden `.agents` folder. This package includes a native executable and the panel. It requires the Codex desktop app.

Disable any previous SessionTree plugin first. Both versions use the same MCP server name. From the extracted directory, run the following in PowerShell with a Codex CLI that supports plugins.

```powershell
codex plugin marketplace add (Get-Location).Path
codex plugin add session-tree@sverda-session-tree
```

Restart the desktop client and open the panel in a new thread. To revert, disable the Desktop plugin and re-enable the upstream plugin.

## Support

This is an independent fork maintained by [Sverda](https://github.com/Sverda). For troubleshooting, include the plugin version and steps that reproduce the problem on synthetic conversations. Keep private session files and credentials out of reports.

The upstream project and this fork use the [MIT license](LICENSE). See `plugins/session-tree/assets/frontend-licenses.txt` for the embedded packages and icons.

## Development

The `desktop` branch contains the React UI, native Rust backend and Windows packaging workflow. The [upstream source](https://github.com/ether-zhang/SessionTree/tree/codex/rust-backend) remains available separately.

Use Node.js 24, Rust 1.96 and a Windows x64 MSVC build environment. The verification script also requires Git and a native Codex CLI. Run these commands from the repository root.

```powershell
npm ci
npm run build:release
cargo test --workspace --locked
npm test
npm run verify:release
```

The build produces a versioned marketplace and plugin in `dist`. Verification installs into an isolated Codex profile and checks the panel, nested parent links and local indexing with synthetic data. For UI-only work, use `npm run build:ui`.
