# SessionTree Desktop

A Windows x64 fork of [SessionTree by ether-zhang](https://github.com/ether-zhang/SessionTree) for browsing local Codex conversations, based on the 0.7.1 native backend. The desktop panel follows the host language and theme. Its dark canvas uses `#101112`.

## Explore a conversation

Open **New tab → More tools → Session Tree** from a conversation.

- In a pane up to 720 px wide, browse an indented list. Use the chevrons to fold branches and scroll to see more conversations.
- Widen the pane for a map. The initial view fits the family when it stays readable. Use the toolbar to zoom, fit the tree or return to the current conversation.
- Search in either view. Matching conversations keep their ancestors for context. Select a conversation to open it. Archived conversations are read-only.

The plugin reads local Codex data and writes a separate index. It uses the parent links recorded by Codex. Cloud-only conversations and remote workspaces are outside its scope.

## Install on Windows

Download the `session-tree-windows-x64` artifact from a successful [native build](https://github.com/Sverda/SessionTree/actions/workflows/native-package.yml). Extract the inner **marketplace** ZIP into a permanent folder. Keep the hidden `.agents` folder. This package includes a native executable and the panel. No development tools are needed to run it.

Disable any previous SessionTree plugin first. Both versions use the same MCP server name. From the extracted directory, run the following in PowerShell with a Codex CLI that supports plugins.

```powershell
codex plugin marketplace add (Get-Location).Path
codex plugin add session-tree@sverda-session-tree
```

Restart the desktop client and open the panel in a new thread. To revert, disable the Desktop plugin and re-enable the upstream plugin.

## Support

This is an independent fork maintained by [Sverda](https://github.com/Sverda). For troubleshooting, include the plugin version and steps that reproduce the problem on synthetic conversations. Keep private session files and credentials out of reports.

The upstream project and this fork use the [MIT license](LICENSE). See `plugins/session-tree/assets/frontend-licenses.txt` for the embedded packages and icons.
