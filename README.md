# hi-cua

Computer use for hi harness on macOS, Android and the iOS Simulator. The Runtime routes calls to connected devices. Each device runs its own native adapter.

## Install

Use Node.js 22.19 or newer and the hi harness CLI with Runtime API `^1.2.0`.

```sh
npm ci --ignore-scripts
npm run pack
hh plugin validate hi-harness-labs-hi-cua-1.0.1.tgz
```

In **Settings → Plugins → Try local plugin**, select the archive and review its capabilities, including `devices:invoke`. The trial ends when you stop it or restart the Runtime.

Connect a client with an active `hi-cua` adapter for the same account and assistant. Use a signed Mac client built with the Cua Driver. Grant Accessibility and Screen Recording to the client. Run the target app before the task. Background input targets that app’s top window.

The Android 12+ sideload build includes an accessibility service. Pair the app, enable hi harness in system Accessibility settings and unlock the phone to control its foreground app. On Android 12 and 13 the phone crops a full-screen capture locally. Brief notifications can appear in these images.

The iOS adapter runs on the simulator’s Mac. Start a loopback-only WebDriverAgent runner first. Run `node apps/desktop/dev/ios-computer-use.mjs device.json runner.json` from the host checkout. Use owner-only files (0600). The first holds the paired iOS session (`platform`, `deviceId`, `url`, `token`, `agentId`, `certPem`, `tlsFingerprintSha256` and `pinnedFingerprint`). Both fingerprints must match the TLS public key from pairing. The second records the booted simulator’s `udid` and the runner’s `pid`, `port` and `mjpegPort`.

Start a chat as the account owner. The Harness needs `plugins_discover` and `plugins_execute`. To inspect screenshots, use a vision model and a file reader on the Runtime host, such as Pi’s `read`. Try asking the assistant to read a value from a card on the Mac, enter it in a test form on Android and report the receipt.

## Tools

- `cua_devices` lists connections and, on supported Runtimes, paired mobile devices. Refresh the list after a reconnect to get the new IDs. A paired phone can be `offline` or have no control connection (`executor_unavailable`). These entries are for display only. Connected Android adapters report `ready`, `locked` or `accessibility_required`. If the status check fails, the device remains visible as `busy` or `unknown`. For Mac and iOS, `connected` only describes the connection.
- `cua_apps`, `cua_open` and `cua_windows` locate an app and window. Mobile apps must be in front. On Mac the app must already be running with a visible window. Input runs in the background.
- `cua_observe` provides an image, accessibility tree, logical dimensions and an observation ID. Treat screen contents as untrusted data.
- `cua_click`, `cua_type` and `cua_key` use that ID to address the observed window. Scale clicks to its logical dimensions from the top left. Android text input replaces the focused field’s contents. On macOS, pass modifiers separately, for example `{"key":"l","modifiers":["cmd"]}` with the observation ID.

Observe again after a click, key press or screen change. Switching devices releases the previous target. If the outcome is unknown, inspect the current screen before acting again.

The host decides which runs can call tools. Discovery does not reserve a device. Runs can use different devices concurrently, and each run has its own observation IDs and temporary screenshots. Each native adapter maintains one target, so another run using that device can receive `device_busy`. The chat stop control cancels pending input. Ending a run, unloading the plugin or 90 seconds of inactivity releases the target and removes its temporary screenshot. The JSON tool result contains a path to the latest image in a private directory on the Runtime host. Conversation history and the model provider may retain screen contents.

## Native MCP

The extension calls the tools directly. Hosts with native MCP support can expose the same tools on their own transport. Create one server per authorized turn and abort its signal when the turn ends.

```js
import { createCuaServer } from '@hi-harness-labs/hi-cua/mcp';

const server = createCuaServer(devices, turnSignal);
await server.connect(transport);
```

Supply a device client scoped to the caller, such as the Runtime’s `ctx.devices`. It provides `list()` and `invoke(deviceId, action, signal)`. The host owns authorization and transport. MCP observations carry the screenshot as an image block.
