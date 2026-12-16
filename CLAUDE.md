# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`iobroker.tradfri` is an ioBroker adapter for the **IKEA Trådfri gateway**. It talks CoAP/DTLS to the gateway through [`node-tradfri-client`](https://github.com/AlCalzone/node-tradfri-client), mirrors devices and groups as ioBroker objects/states (the scenes of a group are the `activeScene` state), and sends state changes back to the gateway. On top of that it provides **virtual groups**: groups that exist only in ioBroker and operate a set of devices one by one.

TypeScript (CommonJS output). Sources live in `src/`, the published/runnable code is the compiled `build/` (`package.json` `main` is `build/main.js`). `build/` is gitignored — always run the build before starting the adapter or the integration tests.

## Commands

```bash
npm run build                             # tsc -p tsconfig.build.json  -> build/
npm run watch                             # same in watch mode
npm run check                             # type check only (tsconfig.json, noEmit)
npm run lint                              # eslint (@iobroker/eslint-config, flat config)
npx eslint -c eslint.config.mjs --fix src # autofix + prettier formatting

npm run test:ts                           # unit tests src/**/*.test.ts (mocha + tsx, node:assert)
npm run test:package                      # validates package.json / io-package.json (fast)
npm run test:integration                  # starts a real js-controller + adapter instance
npm run translate                         # fills admin/i18n/<lang>.json from en.json
npm run release-patch                     # @alcalzone/release-script, moves README changelog into io-package news
```

There is deliberately **no `prepare` script** — `npm ci`/`npm install` does not build. Run `npm run build` yourself after a fresh checkout. Because `build/` is neither committed nor built on install, `common.nogit` is `true` in `io-package.json`: the adapter can only be installed from npm, not from GitHub. The integration test requires that **no** js-controller is running on the machine.

## Architecture

### Layout

| Path | Content |
| --- | --- |
| `src/main.ts` | `TradfriAdapter extends utils.Adapter`: connection, gateway events, state changes |
| `src/lib/global.ts` | `Global` (imported as `_`): the adapter instance and the logger for all modules |
| `src/modules/session.ts` | `session` (imported as `$`): the `TradfriClient`, known devices, groups, virtual groups and the cache of our own objects |
| `src/lib/iobroker-objects.ts` | object IDs and names, object/state definitions (`objectDefinitions`), creating and updating device objects |
| `src/modules/groups.ts` | objects of groups and virtual groups, group state aggregation, add/edit/delete virtual groups |
| `src/modules/operations.ts` | operating virtual groups (one operation per member device) |
| `src/modules/message.ts` | the `sendTo` API |
| `src/lib/deviceManagement.ts` | the device manager (tab "Virtual groups" in the instance settings) |
| `src/lib/fix-objects.ts` | migrations of objects created by old versions, runs on every start |
| `src/modules/custom-subscriptions.ts` | callbacks for state/object changes matching a pattern |
| `admin/jsonConfig.json` | the configuration dialog, translations in `admin/i18n/<lang>.json` |
| `admin/icons/*.png` | device icons, referenced by the objects as `icons/<name>.png` |

`Global` and `session` are module-level singletons, so only **one tradfri instance per process** works: two tradfri instances in the same compact group would share them. Keep that in mind before adding more module state.

`src/lib/adapter-config.d.ts` is hand-maintained and must be kept in sync with `native` in `io-package.json` **and** with `admin/jsonConfig.json`.

### Object IDs

| Object | ID | `native.type` |
| --- | --- | --- |
| lightbulb / plug / blind / air purifier | `L-<id>`, `P-<id>`, `B-<id>`, `AP-<id>` | – |
| remote, motion sensor, repeater, sound remote | `RC-<id>`, `MS-<id>`, `SR-<id>`, `S-<id>` | – |
| gateway group | `G-<id, 5 digits>` | `group` |
| virtual group | `VG-<id, 5 digits>` | `virtual group` |

The IDs are the instance IDs of the gateway and are used by user scripts and visualizations — never change them. `native.instanceId` holds the numeric ID, `native.path` of a state is the property path in the `node-tradfri-client` object (`dig`/`bury` in `src/lib/object-polyfill.ts`).

### Connection and credentials

- `onReady()` discovers the gateway (`discoverGateway`) or uses `host`, then authenticates. With a security code and no `identity`/`psk`, it calls `authenticate()`, stores the generated `identity` and `psk` with the built-in `this.updateConfig()` (merges `native`, restarts the adapter). `securityCode` is kept on purpose (since 2020, commit 0b183fd): when `connect()` fails with `AuthenticationFailed`, the adapter deletes `identity`/`psk` and restarts, and authenticates again with the stored code.
- `identity`/`psk` are in `protectedNative` and `encryptedNative`: js-controller decrypts them into `this.config` on start and encrypts them in `updateConfig()`, the admin decrypts and re-encrypts them on save. They are not in `jsonConfig.json`; json-config only writes changed attributes, so saving the dialog keeps them.
- Up to 3.1.x they were stored in plain text, and js-controller runs such values through the legacy XOR decryption, which yields garbage. `migratePlainTextCredentials()` (first thing in `onReady()`, before any other `updateConfig()`, which would encrypt the garbage) recognizes them with `detectPlainTextCredentials()` (`src/lib/credentials.ts`) and stores them encrypted; this restarts the adapter. If a user saves the dialog of an instance that has not started since the upgrade, the admin encrypts the garbage; the connection then fails with `AuthenticationFailed` and the adapter authenticates again with the stored security code. `test/integrationAdapter.js` checks the migration end to end.
- `node-tradfri-client` logs the psk when it connects; the `customLogger` masks it.
- `watchConnection: true` makes `node-tradfri-client` reconnect forever; `info.connection` follows `connection alive`/`connection lost`.

### State changes

`onStateChange()` handles only non-ack changes of our own states that have `native.path`. It rounds numbers (`roundToDigits`, the transition duration always to 2 digits), clamps to `min`/`max` and dispatches by the `native.type` of the root object:

- `group` → `onGroupStateChange()` — operates the gateway group.
- `virtual group` → `onVirtualGroupStateChange()` — `operateVirtualGroup()` sends the operation to every member device; the state is acknowledged at once.
- otherwise → `onAccessoryStateChange()` — operates the single device.

Light changes (on/off, brightness, color, color temperature, hue/saturation) of lightbulbs and virtual groups are not sent at once: `getLightChanges()` translates them and the `ChangeCollector` (`src/lib/light-changes.ts`) collects them for `COLLECT_DELAY_MS` (50 ms) per lightbulb/virtual group. `sendLightChanges()` then sends what `splitLightChanges()` makes of them (#37): without a transition everything in one request; with a transition "on" plus one property (colors first), every other property on its own, because the gateway ignores some of several properties with a transition; "off" is never combined and sent last. Batches of one lightbulb are sent one after another. A lightbulb state is acknowledged by the gateway's update, or at once if no request was necessary; virtual group states are acknowledged at once. Plugs, blinds, air purifiers and real groups are operated immediately.

After sending, `prepareConfirmation()`/`confirmLight()` check in the background that every lightbulb (also every member of a virtual group) reports the new on/off and brightness values (#41, `src/lib/light-confirmation.ts`): the gateway answers every request, also if a lightbulb missed the command, so only its next report shows whether it reacted. The waiter is registered before sending (`ConfirmationTracker`, fed by `onDeviceUpdated()`), the timeout is `CONFIRM_TIMEOUT_MS` plus the transition time. Without confirmation the missed values are sent again, at most `MAX_RETRIES` times, but only if the lightbulb still has its old values (otherwise somebody else operated it) and no newer on/off or brightness command was sent (`lightGenerations`). Colors are not checked, because RGB lightbulbs report them in another form; the brightness only if the lightbulb is or will be on. Lightbulbs that are not `alive` are not checked.

Group states are aggregated from the members (`updateGroupStates()`): a group state is only set when all members have the same value, otherwise it is deleted. `syncGroupsWithState()` keeps the aggregation up to date when a member state changes.

### Virtual groups

Stored only as ioBroker objects (`VG-*` channels, `native.deviceIDs`); `loadVirtualGroups()` reads them on start. Three ways to change them, all using `addVirtualGroup()`/`editVirtualGroup()`/`deleteVirtualGroup()` in `src/modules/groups.ts`:

- the device manager (`@iobroker/dm-utils`, `supportedMessages.deviceManager` in `io-package.json`, `"type": "deviceManager"` in `jsonConfig.json`);
- the `sendTo` commands `addVirtualGroup`, `editVirtualGroup`, `deleteVirtualGroup` (documented in the README, used by scripts — do not rename);
- editing the objects.

`onMessage()` in `message.ts` ignores `dm:` commands, the device manager handles them itself.

### `sendTo` API

`request` (raw CoAP request), `addVirtualGroup`, `editVirtualGroup`, `deleteVirtualGroup`, `getGroups` (`real`/`virtual`/`both`), `getDevices` (`lightbulb`/`plug`/`blind`/`all`), `getDevice`. The response format (`{ result }` / `{ error }`) must stay as it is.

### Misc conventions

- Timers: `this.setTimeout`/`_.adapter.setTimeout` (auto-cleared on unload), never the globals.
- `main.ts` exports a factory when required (compact mode) and self-starts when run directly. There are no process handlers and no `process.exit()`.
- `alcalzone-shared` is not used anymore (ESM-only since v5): use `Object.entries`/`Object.values`, `filterObject()` and `assertNever()` (`src/lib/helpers.ts`).
- Code and comments are in English.

## Release flow

Changelog lives in `README.md` under the `### **WORK IN PROGRESS**` placeholder; `release-script` (config in `.releaseconfig.json`) moves it into `io-package.json` `common.news`. CI (`.github/workflows/test-and-release.yml`) type-checks and lints (`ioBroker/testing-action-check`), then runs the adapter tests and `npm run test:ts` on Node 22/24/26 × Linux/Windows plus Node 24 on macOS. Pushing a `v*` tag (done by `npm run release-*`) publishes to npm via trusted publishing.
