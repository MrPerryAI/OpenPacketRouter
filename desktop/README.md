# OpenPacketRouter Desktop

The Electron app runs Studio, example networks, lab guides and a simulated device terminal offline on macOS, Windows and Linux. It uses the same simulator and project files as the browser Studio and command-line tools.

## Develop and test

Use Node 22 or newer. From the repository root, set up Studio and desktop dependencies with `npm ci --prefix studio` and `npm ci --prefix desktop`. Then run:

```sh
npm run desktop:dev
npm run desktop:build
npm --prefix desktop run test:unit
npm run studio:build
npm --prefix desktop test
```

The smoke test uses Playwright from the root development dependencies or an existing installation on `NODE_PATH`. It starts Electron with an isolated profile and requires a graphical session where Electron can start. Set `OPR_APP` to a built executable or macOS `.app` to test that build. The test sets `OPR_TEST=1` to redirect the native file dialog and record external links without opening the browser. `test/close.mjs` then closes, quits and reloads the app with unsaved work; put extra Electron options for it in `OPR_ELECTRON_ARGS`.

Regenerate the original router icon on macOS with `node desktop/tools/make-icons.mjs`. The script uses the existing Playwright and Chromium installation to rasterize `desktop/build/icon.svg`, then uses `sips` and Node to create the platform icons.

## Projects and menus

- A project is **one file**: the same `.opr` file (JSON; the older `.opr-project.json` name still opens) that browser Studio's **Save project** and **Open project…** use. It holds the spec, the actions and the map layout together. The desktop app does not have its own format: Studio builds and reads the file (`projectToFile` and `fileToProject` in `studio/src/store.js`), and the desktop side only shows the native dialogs and reads and writes the file (`window.oprDesktop.openProject()` and `saveProject(contents)`).
- **File → New / Open… / Open Recent / Save / Save As…** ask Studio to run the same function as the toolbar button, so the toolbar buttons and the menu agree. **Save** writes to the project file you opened or last saved. The first save and **Save As…** ask for a name (default `<name>.opr`). `.opr` is registered as the app's file type (only `.opr`, never `.json` or `.yaml`): double-clicking a `.opr` file opens it here (macOS `open-file`, Windows and Linux command-line argument, also when the app is already running, where the second launch forwards the file to the existing window). Opening goes through the same path as **File → Open**, so the unsaved-changes prompt still applies. The app has no auto-update: no update metadata is generated and there is no updater code.
- **Open** also accepts an older `.opr-project.json` and a plain JSON or YAML network file. In Studio, choose **Files** and then **Download network (JSON)** or **Download network (YAML)** to download one. If a `<name>.actions.json` sits beside it (`lesson.spec.json`, `lesson.json` and `lesson.yaml` all pair with `lesson.actions.json`), its actions are opened with it. The next **Save** asks for a project file name. To validate a plain network file, use `openpacketrouter check lesson.spec.json`.
- The title shows the filename and an asterisk for unsaved changes (Studio reports its unsaved state to the window). Closing or quitting with unsaved changes offers **Save**, **Discard** and **Cancel**; replacing the project from inside Studio (New, Open, a lab) uses Studio's own confirmation. Studio’s **Restore autosave…** is available independently of the disk file. **Open Recent** keeps up to ten files and includes **Clear**. The window restores its most recent usable size and position.
- **Edit** provides the standard editing shortcuts. **View** includes zoom, full screen and Terminal. The development app also includes Reload and Developer Tools.
- **Help** opens the formatted Studio guide and CLI reference offline. The Studio guide shows the steps for working in the app. **Documentation folder** opens the source guides. Help also links to the project repository and shows the app version and Apache License 2.0.

## Terminal

Open **View → Terminal**, pick a device, then choose **Connect**. The terminal opens a copy of the current Studio network, including unsaved topology and configuration changes. Connecting again starts another session on the same copy. Changes made here, including `write memory`, apply only to that copy and are discarded when you close the window; reopening it takes a fresh copy. To edit the project and save it, use the device CLI in Studio.

The xterm window displays the transcript and uses a line input for commands and passwords. Press Enter to send a command. The copy advances during commands, as in the CLI’s scripted mode. For live key-by-key help, completion, paging and asynchronous logs, use the standalone interactive CLI.

## Security and offline operation

Studio uses a secure, stable `app://studio/` origin for fetches, autosave and layout storage. Electron serves the application assets and example data from the bundle. The protocol checks paths, and the CSP limits resource loads to those in the bundle plus inline styles and data images. Renderers run sandboxed with context isolation, web security and a narrowly scoped preload. The main process owns native file dialogs and validates IPC senders and inputs. HTTP and HTTPS links open in the system browser. In-app navigation and popups are blocked. The terminal and documentation use separate local origins.

## Packaging and signing

`npm run desktop:build` targets the current OS. To select a platform explicitly, run the corresponding command on that platform.

| Platform | Command | Installer |
| --- | --- | --- |
| macOS | `npm --prefix desktop run build:mac` | Separate arm64 and x64 DMGs |
| Windows | `npm --prefix desktop run build:win` | x64 NSIS installer |
| Linux | `npm --prefix desktop run build:linux` | AppImage and Debian package |

The build prepares Studio, the examples, documentation and CLI code, then bundles the runtime with Electron Builder. The installers go to `desktop/dist/`. The app ID `com.openpacketrouter.desktop` is a placeholder for the project owner to confirm before distribution. Auto-update is an open question.

Signing is off by default. On macOS, supply `CSC_LINK` and `CSC_KEY_PASSWORD` for a Developer ID certificate, or `CSC_NAME` for an identity in the local keychain. Signed builds enable hardened runtime and use the bundled entitlements. Set `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` together to submit the signed app to Apple’s notarization service and staple the result. On Windows, set `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` (or `CSC_LINK` and `CSC_KEY_PASSWORD` on the Windows build host).

For a trusted unsigned build, older macOS releases may offer **Open** when you right-click the app. On recent macOS versions, try launching the app, then use **System Settings → Privacy & Security → Open Anyway**. For a trusted local test build, `xattr -dr com.apple.quarantine /Applications/OpenPacketRouter.app` removes quarantine from that copy. [Apple’s Gatekeeper instructions](https://support.apple.com/en-us/102445)

On Windows, SmartScreen may flag an unsigned installer. For a trusted installer, choose **More info → Run anyway** if your Windows policy offers it. [Microsoft’s SmartScreen overview](https://support.microsoft.com/en-us/windows/security/windows-security/app-browser-control-in-the-windows-security-app)

The GitHub Actions workflow runs on `v*` tags and manual dispatch. It uploads installers as workflow artifacts with publishing disabled. Configure signing values as repository secrets to sign the corresponding platform’s artifacts. Missing secrets leave the builds unsigned.
