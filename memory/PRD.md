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
- Persistence: `app.settings.saveSetting("LayerMemo", "notes_<i>", chunk)` with chunk size
  7500 chars and a `notes_count` key. Legacy single `notes` key auto-migrates on load.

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
- Dark, premium 320-wide UI: header w/ status dot, active-context block, textarea, tag
  dropdown, accent Save button, search, scrollable notes list w/ comp/layer/tag badges,
  hover "→ Navigate" hint, resolve/delete icon buttons, footer stats bar (total/open/#todo/
  resolved), toast notifications.
- `main.js` wires CSInterface.evalScript to all JSX functions, escapes payloads via
  `JSON.stringify`, refreshes context on window focus, supports Ctrl/Cmd+Enter quick save,
  client-side filter across text/comp/layer/tag.
- `layerMemo.jsx` saves notes inside the `.aep` via `app.settings`, splits storage into
  `notes_0..N` chunks of 7500 chars with a `notes_count` index, includes Crockford JSON
  polyfill for ES3 ExtendScript, navigates via `comp.openInViewer()` and selects layer by
  name (with deselect-others first), and reads active comp + first selected layer for
  context.
- `data-testid` attributes added on every interactive / status element.
- Validated: manifest XML parses, `.debug` XML parses, `main.js` and `CSInterface.js` pass
  `node --check`, JSX body (with `#target` line stripped) passes `node --check`, CSS braces
  balanced, HTML parses cleanly.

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
