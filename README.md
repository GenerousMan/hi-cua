# hi-cua

A hi harness extension for operating connected devices. The Runtime loads the plugin. Each device supplies its own native adapter. This package contains no native driver and opens no network port.

## Requirements

- A hi harness Runtime that exposes `ctx.devices.list()` and `ctx.devices.invoke(id, action, signal)` to trusted extensions, with the `devices:invoke` grant. This capability is required in addition to the Runtime API version check.
- An online device adapter registered as `hi-cua` for the same account and agent. Pairing by itself does not provide an executor. macOS needs Accessibility and Screen Recording. Android uses an accessibility service. iOS here refers to a simulator controlled by a Mac.
- An interactive, owner-initiated conversation with the `plugins_discover` and `plugins_execute` tools. To see images through the JSON plugin API, the model needs vision and a file-reading tool such as Pi's `read` with access to the Runtime's temporary directory.

## Build and try

Use Node.js 22.19 or newer and npm.

```sh
npm ci --ignore-scripts
npm run pack
hh plugin validate hi-harness-labs-hi-cua-0.1.0.tgz
```

The pack command bundles the private MCP client and server, collects notices, runs the tests, and produces a self-contained archive. The validation command uses the matching hi harness CLI.

Choose **Settings → Plugins → Try local plugin** (设置 → 插件 → 试装本地插件), select the archive, and review the requested capabilities. The trial ends when stopped or when the Runtime restarts. No separate MCP server configuration is needed.

Give the model a goal in an isolated test session. For example, ask it to read the number displayed in a card on the Mac, enter that number into the test form on Android, and report the receipt. The model discovers both devices and windows itself.

## Tools and lifecycle

The extension registers the same tools on the host and in a private, in-memory MCP session. The host supplies authentication and transport. The plugin translates screen observations and routes input.

| Tool | Behavior |
| --- | --- |
| `cua_devices` | List available connections. Rediscover devices after a reconnect. |
| `cua_apps`, `cua_open`, `cua_windows` | List apps, open an app on mobile, or obtain visible window IDs. On Mac, the target must already be running. |
| `cua_observe` | Return an image, tree, logical width and height, and an opaque observation ID. |
| `cua_click`, `cua_type`, `cua_key` | Use the latest observation ID. Scale clicks to logical window coordinates from the top left. Android text input replaces the focused field's contents. |

One interactive turn at a time can use the extension. Input cannot override the connection, application or window of its observation. Switching devices releases the previous target. Reobserve after a screen change. If the outcome is unknown, inspect the result before taking another action. The plugin never automatically replays input.

Stop through the normal conversation control. Cancellation aborts outstanding calls. Ending the turn, unloading the plugin or 90 seconds of inactivity closes the session. Already delivered input cannot be undone.

The native MCP observation contains an image block. The JSON bridge writes only the latest image to a private temporary directory on the Runtime host and returns its path to the model. Normal cleanup deletes those files. Images and screen text can still be retained in conversation history or by the model provider. Treat all displayed content as untrusted data.
