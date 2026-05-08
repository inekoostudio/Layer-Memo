# LayerMemo — PRD

## Original problem statement
Build a professional Adobe After Effects CEP Extension named **LayerMemo** for **Inekoo Studio**
(`com.inekoostudio.layerMemo`) that lets motion designers attach text notes to specific
layers/comps inside AE and navigate back to them. Notes persist inside the `.aep` project file
via `app.settings` — no external files. Built with HTML/CSS/JS + ExtendScript only. CEP panel
extension (not a web app), AE 2020–2025, AEFT host range `[16.0,99.9]`.

## Architecture
- CEP panel extension scaffolded at `/app/com.inekoostudio.layerMemo/`.
- Client (CEF, Chromium): `client/index.html` + `client/style.css` + `client/main.js` +
  `client/CSInterface.js` (official Adobe v11).
- Host (ExtendScript / AE engine): `host/layerMemo.jsx`.
- Manifest: `CSXS/manifest.xml` — Version 7.0, AEFT `[16.0,99.9]`, panel 320×560,
  `--enable-nodejs`, `--mixed-context`, menu name `LayerMemo`.
- `.debug` for Chromium remote-debug on port 8088 (PlayerDebugMode = 1).
- Persistence (per-project, v2): notes live INSIDE the .aep file in a hidden
  `FolderItem` named `__LayerMemo_Storage__` in `app.project.rootFolder`. The
  folder's `comment` holds `LM_INDEX:<N>`; chunks are stored on the comments
  of nested `__LM_Chunk_<i>` FolderItems (each ≤ 7500 chars). Notes therefore
  travel with the .aep and switch automatically when the user opens another
  project. `app.settings` is now used ONLY for UI prefs (markers_enabled).
  Legacy notes left over in `app.settings` from v1 can be opt-in imported via
  the ⚙ menu (`LM_hasLegacyNotes` / `LM_importLegacyNotes` / `LM_clearLegacyNotes`).

## File tree
```
com.inekoostudio.layerMemo/
├── .debug
├── CSXS/
│   └── manifest.xml
├── client/
│   ├── CSInterface.js          (Adobe official, v11)
│   ├── index.html
│   ├── main.js                 (LM_loadNotes / LM_saveNote / LM_deleteNote /
│   │                            LM_resolveNote / LM_navigateTo / LM_filterNotes /
│   │                            LM_getContext)
│   └── style.css               (#141414 bg, #ff9f1a accent, dark premium UI)
├── host/
│   └── layerMemo.jsx           (LM_saveNote / LM_getNotes / LM_deleteNote /
│                                LM_resolveNote / LM_navigateTo / LM_getContext +
│                                JSON polyfill for ExtendScript)
└── icons/
    └── icon.png                (placeholder LM mark, replaceable)
```

## What's been implemented (Apr 29, 2026)
- Full `manifest.xml` with required CEFCommandLine flags and panel geometry.
- Dark, premium 320-wide UI: project pill at the top showing the active .aep
  filename (with "· unsaved" hint when the project hasn't been saved yet),
  header w/ status dot, active-context block, textarea, tag dropdown, accent
  Save button, search, scrollable notes list w/ comp/layer/tag badges,
  hover "→ Navigate" hint, resolve/delete icon buttons, footer stats bar
  (total/open/#todo/resolved), toast notifications.
- `main.js` wires CSInterface.evalScript to all JSX functions, escapes
  payloads via `JSON.stringify`, refreshes context on window focus, supports
  Ctrl/Cmd+Enter quick save, client-side filter across text/comp/layer/tag,
  detects project-switches between focus events (via `projectPath`/`projectName`
  in the context payload) and reloads notes for the now-active .aep with a
  "Switched to <project>" toast.
- `layerMemo.jsx` saves notes inside the `.aep` itself via a hidden
  `__LayerMemo_Storage__` FolderItem (chunked into `__LM_Chunk_<i>`
  subfolder comments of ≤ 7500 chars), so notes are scoped to and travel
  with the project file. Includes Crockford JSON polyfill for ES3
  ExtendScript, navigates via `comp.openInViewer()` and selects layer by
  name / id (with deselect-others first), reads active comp + first selected
  layer + project identity for context, and exposes opt-in legacy-import
  helpers (`LM_hasLegacyNotes`, `LM_importLegacyNotes`, `LM_clearLegacyNotes`)
  for users coming from the v1 `app.settings`-based store.
- `data-testid` attributes added on every interactive / status element.
- Validated: manifest XML parses, `.debug` XML parses, `main.js` and
  `CSInterface.js` pass `node --check`, JSX body (with `#target` line
  stripped) passes `node --check`, CSS braces balanced, HTML parses cleanly.

## Install (dev mode)
1. Enable PlayerDebugMode:
   - macOS: `defaults write com.adobe.CSXS.11 PlayerDebugMode 1`
   - Windows: set `PlayerDebugMode = 1` (string) under
     `HKEY_CURRENT_USER\Software\Adobe\CSXS.11`
2. Copy the `com.inekoostudio.layerMemo/` folder into:
   - macOS: `~/Library/Application Support/Adobe/CEP/extensions/`
   - Windows: `C:\Users\<you>\AppData\Roaming\Adobe\CEP\extensions\`
3. Launch After Effects → `Window > Extensions > LayerMemo`.
4. Optional: open `http://localhost:8088` in Chrome to live-debug the panel.

## Backlog / Next action items
- P1: ZXP signing pipeline (ZXPSignCmd) + cert generation script for aescripts.com upload.
- P1: Optional per-layer attachment via `layer.id` (resilient to layer renames).
- P2: Bulk export/import notes as JSON file.
- P2: Color-only filter chips above the list (todo / client / bug / done / all).
- P2: Localisation pass (currently English-only).

## Testing
This is a CEP-only artifact (no backend, no web frontend). It cannot be exercised by the
web `testing_agent_v3` — runtime testing requires Adobe After Effects. Static validation
performed: XML parse, JS syntax, CSS balance, HTML parse, file-tree completeness.
