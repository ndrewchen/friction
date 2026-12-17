# friction

A Chrome extension that blocks sites or adds friction to them (waits, questions, typing a phrase, hidden feeds,
time and visit budgets, focus modes), configured by the AI agent you already use. Ask Claude Code to "block
social media on weekday mornings" and it writes the rules.

## How it works

```
your agent ──MCP──▶ webmcp-local-relay (127.0.0.1:9333) ◀──WebSocket── friction extension ──▶ every page
```

The extension serves `friction_*` tools through [`@mcp-b/webmcp-local-relay`](https://www.npmjs.com/package/@mcp-b/webmcp-local-relay),
a small local MCP server your agent starts. Rules apply to open tabs the moment they change.

- [Config primitives](docs/primitives.md): rules, conditions, steps, passes, counters, modes
- [Architecture](docs/architecture.md)
- [Example config](examples/example.config.json) and [JSON Schema](schema/config.schema.json)

## Install

Requires Chrome 116+, Node 22.12+ or 24+ (CI uses 26), and pnpm (`corepack enable`, or `npm install -g pnpm`).

1. Build the extension:
   ```bash
   git clone https://github.com/ndrewchen/friction.git && cd friction
   pnpm install && pnpm build
   ```
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose
   `packages/extension/.output/chrome-mv3`.
3. Add the relay to your agent once. For Claude Code:
   ```bash
   claude mcp add friction -- npx -y @mcp-b/webmcp-local-relay@7.0.0 --port 9333 --widget-origin chrome-extension://gffblmdfadpppiemohdncfifdjchglcg
   ```
   For other MCP clients, add it as a stdio server:
   ```json
   {
     "mcpServers": {
       "friction": {
         "command": "npx",
         "args": ["-y", "@mcp-b/webmcp-local-relay@7.0.0", "--port", "9333",
                  "--widget-origin", "chrome-extension://gffblmdfadpppiemohdncfifdjchglcg"]
       }
     }
   }
   ```

The relay runs only while your agent does, so the extension connects after the agent starts: at once if you
switch tabs or load a page, otherwise within 30 seconds. Its `friction_*` tools appear in the agent then; if
the agent reports them missing right after starting, give it that long and ask again.
The popup shows whether an agent is connected, the current modes and counters, and a JSON editor.

**Tools from the first message (optional).** To keep the extension connected between agent sessions, run a
relay on its own; agents' relays then join it and have the tools at once (and take over if it stops). It
costs one Node process, about 75 MB of memory and next to no CPU. On macOS, as a login service:
```bash
cat > ~/Library/LaunchAgents/dev.friction.relay.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.friction.relay</string>
  <key>ProgramArguments</key><array>
    <string>$(which node)</string><string>$PWD/packages/extension/scripts/relay-service.mjs</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/friction-relay.log</string>
</dict></plist>
EOF
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.friction.relay.plist
```
Run it from the repository root. To remove it: `launchctl bootout gui/$(id -u)/dev.friction.relay` and delete
the file.

**Port 9333 taken?** Start the relay with another `--port`, then set the same port in the extension: open
`chrome://extensions`, click **service worker** on the friction card, and run
`chrome.storage.local.set({ relayPort: 9444 })` in its console. It reconnects at once.

## Privacy and security

- Your config, counters and activity log live only in the extension's local storage.
- Anything an agent reads through the tools leaves with it: `friction_get_stats` returns recent events,
  including URLs you were blocked on and what you typed into `ask` hurdles. If your agent uses a cloud model,
  that goes to its provider.
- The relay listens on `127.0.0.1` only. `--widget-origin` stops web pages from posing as the extension, but
  any program running as you can connect to the relay and use the tools, as it could edit your files anyway.
- The extension id is pinned by the public `key` in `wxt.config.ts`, so unpacked installs get the same id
  everywhere. Only the public half of that key is in the repository.

## Develop

```bash
pnpm install
pnpm typecheck
pnpm test        # unit tests, plus relay-bridge against the real relay
pnpm --filter @friction/extension exec playwright install chromium   # once
pnpm test:e2e    # builds the extension and drives it in Chromium through a real relay
```

After changing the code, `pnpm build` and ask your agent to call `friction_reload`: the extension restarts from
the new files without a trip to `chrome://extensions`.

| Package | |
|---|---|
| [`packages/engine`](packages/engine) | Pure decision logic and validation |
| [`packages/relay-bridge`](packages/relay-bridge) | Reusable: serve MCP tools from any extension's service worker |
| [`packages/extension`](packages/extension) | The extension (WXT) |

## License

MIT
