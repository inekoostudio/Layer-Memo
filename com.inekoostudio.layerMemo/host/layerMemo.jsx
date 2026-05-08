/* ==========================================================================
   LayerMemo — layerMemo.jsx
   Inekoo Studio
   --------------------------------------------------------------------------
   ExtendScript host for the LayerMemo CEP panel.

   Persistence (v2 — per-project, lives INSIDE the .aep):
     Notes are stored in a hidden FolderItem inside app.project.rootFolder
     so they travel with the .aep file and switch automatically when the
     user opens a different project.

         project root
         └── __LayerMemo_Storage__   FolderItem
             comment = "LM_INDEX:<N>"
             ├── __LM_Chunk_0        FolderItem   comment = JSON chunk 0
             ├── __LM_Chunk_1        FolderItem   comment = JSON chunk 1
             ...

     Each chunk is capped at LM_CHUNK_SIZE chars to stay well below any
     per-comment limits AE might impose. Notes are persisted only when the
     user saves the .aep (AE marks the project dirty automatically).

   `app.settings` (per-user / per-AE-install) is NO LONGER used for notes —
   that was the old behaviour and caused notes from one project to bleed
   into every other project. It is still used for purely-UI preferences
   such as `markers_enabled`. Legacy notes left over in app.settings can
   be imported on demand via LM_importLegacyNotes() / LM_clearLegacyNotes().
   ========================================================================== */

#target aftereffects

// --------------------------------------------------------------------------
// Polyfills (ExtendScript is ES3-ish)
// --------------------------------------------------------------------------
if (typeof JSON === "undefined") {
    // Minimal Crockford JSON (douglascrockford/JSON-js) — trimmed.
    // Provides JSON.parse and JSON.stringify in ExtendScript.
    JSON = (function () {
        "use strict";
        function f(n) { return n < 10 ? "0" + n : n; }
        var rx_escapable = /[\\\"\u0000-\u001f\u007f-\u009f\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
        var meta = {
            "\b": "\\b", "\t": "\\t", "\n": "\\n",
            "\f": "\\f", "\r": "\\r", "\"": "\\\"", "\\": "\\\\"
        };
        var gap, indent, rep;

        function quote(string) {
            rx_escapable.lastIndex = 0;
            return rx_escapable.test(string)
                ? "\"" + string.replace(rx_escapable, function (a) {
                    var c = meta[a];
                    return typeof c === "string" ? c
                        : "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
                }) + "\""
                : "\"" + string + "\"";
        }

        function str(key, holder) {
            var i, k, v, length, mind = gap, partial, value = holder[key];
            if (value && typeof value === "object" &&
                typeof value.toJSON === "function") {
                value = value.toJSON(key);
            }
            if (typeof rep === "function") value = rep.call(holder, key, value);
            switch (typeof value) {
                case "string":  return quote(value);
                case "number":  return isFinite(value) ? String(value) : "null";
                case "boolean":
                case "null":    return String(value);
                case "object":
                    if (!value) return "null";
                    gap += indent;
                    partial = [];
                    if (Object.prototype.toString.apply(value) === "[object Array]") {
                        length = value.length;
                        for (i = 0; i < length; i += 1) {
                            partial[i] = str(i, value) || "null";
                        }
                        v = partial.length === 0 ? "[]"
                            : gap ? "[\n" + gap + partial.join(",\n" + gap) + "\n" + mind + "]"
                                  : "[" + partial.join(",") + "]";
                        gap = mind;
                        return v;
                    }
                    if (rep && typeof rep === "object") {
                        length = rep.length;
                        for (i = 0; i < length; i += 1) {
                            if (typeof rep[i] === "string") {
                                k = rep[i];
                                v = str(k, value);
                                if (v) partial.push(quote(k) + (gap ? ": " : ":") + v);
                            }
                        }
                    } else {
                        for (k in value) {
                            if (Object.prototype.hasOwnProperty.call(value, k)) {
                                v = str(k, value);
                                if (v) partial.push(quote(k) + (gap ? ": " : ":") + v);
                            }
                        }
                    }
                    v = partial.length === 0 ? "{}"
                        : gap ? "{\n" + gap + partial.join(",\n" + gap) + "\n" + mind + "}"
                              : "{" + partial.join(",") + "}";
                    gap = mind;
                    return v;
            }
            return undefined;
        }

        return {
            stringify: function (value, replacer, space) {
                var i;
                gap = ""; indent = "";
                if (typeof space === "number") {
                    for (i = 0; i < space; i += 1) indent += " ";
                } else if (typeof space === "string") {
                    indent = space;
                }
                rep = replacer;
                if (replacer && typeof replacer !== "function" &&
                    (typeof replacer !== "object" || typeof replacer.length !== "number")) {
                    throw new Error("JSON.stringify");
                }
                return str("", { "": value });
            },

            parse: function (text, reviver) {
                // Use eval-based parse with the standard guarding regexes.
                var j;
                function walk(holder, key) {
                    var k, v, value = holder[key];
                    if (value && typeof value === "object") {
                        for (k in value) {
                            if (Object.prototype.hasOwnProperty.call(value, k)) {
                                v = walk(value, k);
                                if (v !== undefined) value[k] = v;
                                else delete value[k];
                            }
                        }
                    }
                    return reviver.call(holder, key, value);
                }
                text = String(text);
                var rx_one  = /^[\],:{}\s]*$/;
                var rx_two  = /\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4})/g;
                var rx_three= /"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g;
                var rx_four = /(?:^|:|,)(?:\s*\[)+/g;
                if (rx_one.test(
                        text.replace(rx_two, "@")
                            .replace(rx_three, "]")
                            .replace(rx_four, ""))) {
                    j = eval("(" + text + ")");
                    return (typeof reviver === "function") ? walk({ "": j }, "") : j;
                }
                throw new SyntaxError("JSON.parse");
            }
        };
    })();
}

// --------------------------------------------------------------------------
// Constants
// --------------------------------------------------------------------------
var LM_SECTION    = "LayerMemo";       // app.settings section (UI prefs only)
var LM_KEY_COUNT  = "notes_count";     // legacy app.settings key (read-only / migration)
var LM_KEY_PREFIX = "notes_";          // legacy app.settings key prefix
var LM_CHUNK_SIZE = 7500;              // safe under per-comment advisory limits

// Project-scoped storage (lives inside the .aep file)
var LM_STORAGE_FOLDER_NAME = "__LayerMemo_Storage__";
var LM_CHUNK_FOLDER_PREFIX = "__LM_Chunk_";
var LM_STORAGE_INDEX_TAG   = "LM_INDEX:";  // marker prefix in the storage folder's comment

// Unique marker comment used to tag layers that carry LayerMemo notes.
// Obscure enough to avoid user-marker collisions but readable in the timeline.
var LM_MARKER_TAG = "\uD83D\uDCDD LayerMemo"; // 📝 LayerMemo

// --------------------------------------------------------------------------
// Internal helpers — finders (ID-first with name fallback)
// --------------------------------------------------------------------------
function _lm_safeId(obj) {
    // layer.id / CompItem.id exist in AE 22.0+ (CC 2022). Older AE throws.
    try {
        var v = obj.id;
        if (typeof v === "number" && v > 0) return v;
    } catch (e) {}
    return null;
}

function _lm_findComp(compId, compName) {
    if (!app.project) return null;
    // 1) Match by stable ID if we have one and the AE version supports it
    if (compId) {
        try {
            if (app.project.itemByID) {
                var byId = app.project.itemByID(compId);
                if (byId && byId instanceof CompItem) return byId;
            }
        } catch (e) {}
        // Manual scan fallback (some AE builds)
        try {
            for (var i = 1; i <= app.project.numItems; i++) {
                var it = app.project.item(i);
                if (it instanceof CompItem && _lm_safeId(it) === compId) return it;
            }
        } catch (e2) {}
    }
    // 2) Fallback to name match
    if (compName) {
        for (var j = 1; j <= app.project.numItems; j++) {
            var it2 = app.project.item(j);
            if (it2 instanceof CompItem && it2.name === compName) return it2;
        }
    }
    return null;
}

function _lm_findLayerInComp(comp, layerId, layerName) {
    if (!comp) return null;
    // 1) ID match
    if (layerId) {
        for (var i = 1; i <= comp.numLayers; i++) {
            if (_lm_safeId(comp.layer(i)) === layerId) return comp.layer(i);
        }
    }
    // 2) Name fallback
    if (layerName) {
        for (var j = 1; j <= comp.numLayers; j++) {
            if (comp.layer(j).name === layerName) return comp.layer(j);
        }
    }
    return null;
}

// --------------------------------------------------------------------------
// Internal helpers — settings (UI prefs only, e.g. markers_enabled)
// --------------------------------------------------------------------------
function _lm_haveSetting(section, key) {
    try {
        // After Effects 16+ supports app.settings.haveSetting
        if (app.settings && app.settings.haveSetting) {
            return app.settings.haveSetting(section, key);
        }
    } catch (e) { /* fallthrough */ }
    return false;
}

// --------------------------------------------------------------------------
// Internal helpers — project-scoped storage
//
// Notes live inside the .aep itself so they travel with the project file
// and switch automatically when the user opens another project.
// --------------------------------------------------------------------------
function _lm_findStorageFolder() {
    if (!app.project) return null;
    var root;
    try { root = app.project.rootFolder; } catch (e0) { return null; }
    if (!root) return null;

    var byName = null, byTag = null;
    for (var i = 1; i <= root.numItems; i++) {
        var it;
        try { it = root.item(i); } catch (e1) { continue; }
        if (!(it instanceof FolderItem)) continue;
        if (!byName && it.name === LM_STORAGE_FOLDER_NAME) byName = it;
        if (!byTag) {
            try {
                if (it.comment && it.comment.indexOf(LM_STORAGE_INDEX_TAG) === 0) byTag = it;
            } catch (e2) {}
        }
    }
    return byName || byTag;
}

function _lm_getOrCreateStorageFolder() {
    if (!app.project) return null;
    var f = _lm_findStorageFolder();
    if (f) return f;
    try {
        f = app.project.items.addFolder(LM_STORAGE_FOLDER_NAME);
    } catch (e) {
        return null;
    }
    try { f.comment = LM_STORAGE_INDEX_TAG + "0"; } catch (e2) {}
    try { f.label = 0; } catch (e3) {} // no label color → low visibility
    return f;
}

function _lm_clearChunkFolders(storage) {
    if (!storage) return;
    // Reverse iterate so indices remain valid as we delete
    for (var i = storage.numItems; i >= 1; i--) {
        var it;
        try { it = storage.item(i); } catch (e) { continue; }
        if (it instanceof FolderItem &&
            it.name && it.name.indexOf(LM_CHUNK_FOLDER_PREFIX) === 0) {
            try { it.remove(); } catch (e2) {}
        }
    }
}

function _lm_loadRawNotesString() {
    var storage = _lm_findStorageFolder();
    if (!storage) return "";

    var idxStr = "";
    try { idxStr = storage.comment || ""; } catch (e0) {}
    var m = /^LM_INDEX:(\d+)/.exec(idxStr);
    if (!m) return "";
    var count = parseInt(m[1], 10) || 0;
    if (count <= 0) return "";

    // Map chunk-index → folder so order is independent of bin order
    var byIndex = {};
    for (var i = 1; i <= storage.numItems; i++) {
        var it;
        try { it = storage.item(i); } catch (e1) { continue; }
        if (it instanceof FolderItem &&
            it.name && it.name.indexOf(LM_CHUNK_FOLDER_PREFIX) === 0) {
            var n = parseInt(it.name.substring(LM_CHUNK_FOLDER_PREFIX.length), 10);
            if (!isNaN(n)) byIndex[n] = it;
        }
    }
    var combined = "";
    for (var k = 0; k < count; k++) {
        var sub = byIndex[k];
        if (!sub) continue;
        try { combined += (sub.comment || ""); } catch (e2) {}
    }
    return combined;
}

function _lm_saveRawNotesString(jsonString) {
    var storage = _lm_getOrCreateStorageFolder();
    if (!storage) return false;

    _lm_clearChunkFolders(storage);

    if (!jsonString) jsonString = "[]";
    var total = jsonString.length;
    var chunks = Math.max(1, Math.ceil(total / LM_CHUNK_SIZE));

    for (var c = 0; c < chunks; c++) {
        var slice = jsonString.substr(c * LM_CHUNK_SIZE, LM_CHUNK_SIZE);
        var sub;
        try {
            sub = app.project.items.addFolder(LM_CHUNK_FOLDER_PREFIX + c);
        } catch (e) { continue; }
        try { sub.parentFolder = storage; } catch (e2) {}
        try { sub.label = 0;             } catch (e3) {}
        try { sub.comment = slice;       } catch (e4) {}
    }
    try { storage.comment = LM_STORAGE_INDEX_TAG + chunks; } catch (e5) {}
    return true;
}

function _lm_getNotesArray() {
    var raw = _lm_loadRawNotesString();
    if (!raw) return [];
    try {
        var arr = JSON.parse(raw);
        if (!arr || arr.length === undefined) return [];
        return arr;
    } catch (e) {
        return [];
    }
}

function _lm_setNotesArray(arr) {
    if (!arr || arr.length === undefined) arr = [];
    var json = JSON.stringify(arr);
    var ok = _lm_saveRawNotesString(json);
    if (!ok) throw new Error("LayerMemo: could not write to project storage");
}

// --------------------------------------------------------------------------
// Legacy migration — notes that lived in app.settings before v2 of the
// per-project storage. We never auto-import (those notes might belong to
// a different .aep). The panel offers an explicit "Import legacy global
// notes…" button when LM_hasLegacyNotes() reports any.
// --------------------------------------------------------------------------
function _lm_loadLegacyRawString() {
    if (_lm_haveSetting(LM_SECTION, LM_KEY_COUNT)) {
        var countStr = app.settings.getSetting(LM_SECTION, LM_KEY_COUNT);
        var count = parseInt(countStr, 10);
        if (isNaN(count) || count < 1) return "";
        var combined = "";
        for (var i = 0; i < count; i++) {
            var k = LM_KEY_PREFIX + i;
            if (_lm_haveSetting(LM_SECTION, k)) {
                combined += app.settings.getSetting(LM_SECTION, k) || "";
            }
        }
        return combined;
    }
    if (_lm_haveSetting(LM_SECTION, "notes")) {
        return app.settings.getSetting(LM_SECTION, "notes") || "";
    }
    return "";
}

// --------------------------------------------------------------------------
// Public JSX functions (called from main.js via evalScript)
// --------------------------------------------------------------------------

/**
 * LM_saveNote(jsonString)
 *   jsonString: a JSON-encoded note object.
 *   Pushes the note into the notes array and persists.
 */
function LM_saveNote(jsonString) {
    try {
        if (!jsonString) return "error: empty payload";
        var note = JSON.parse(jsonString);
        if (!note || typeof note !== "object") return "error: invalid note";

        // Defensive defaults
        if (!note.id)        note.id        = "lm_" + (new Date()).getTime();
        if (note.resolved !== true) note.resolved = false;
        if (typeof note.createdAt !== "number") {
            note.createdAt = Math.floor((new Date()).getTime() / 1000);
        }

        var notes = _lm_getNotesArray();
        notes.push(note);
        _lm_setNotesArray(notes);
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

/**
 * LM_getNotes()
 *   Returns full notes array as a JSON string.
 */
function LM_getNotes() {
    try {
        var notes = _lm_getNotesArray();
        return JSON.stringify(notes);
    } catch (e) {
        return "[]";
    }
}

/**
 * LM_deleteNote(id)
 *   Removes the note matching the given id.
 */
function LM_deleteNote(id) {
    try {
        if (!id) return "error: missing id";
        var notes = _lm_getNotesArray();
        var out = [];
        for (var i = 0; i < notes.length; i++) {
            if (notes[i] && notes[i].id !== id) out.push(notes[i]);
        }
        _lm_setNotesArray(out);
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

/**
 * LM_resolveNote(id)
 *   Toggles the resolved boolean on the matching note.
 */
function LM_resolveNote(id) {
    try {
        if (!id) return "error: missing id";
        var notes = _lm_getNotesArray();
        var found = false;
        for (var i = 0; i < notes.length; i++) {
            if (notes[i] && notes[i].id === id) {
                notes[i].resolved = !notes[i].resolved;
                found = true;
                break;
            }
        }
        if (!found) return "error: not found";
        _lm_setNotesArray(notes);
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

/**
 * LM_navigateTo(compName, layerName, compId, layerId)
 *   Opens the comp in the viewer and selects the layer. Prefers ID lookup
 *   (survives renames), falls back to name lookup for older AE or legacy notes.
 *   compId / layerId are optional (pass "" / 0 when unknown).
 */
function LM_navigateTo(compName, layerName, compId, layerId) {
    try {
        if (!app.project) return "error: no project";
        compId  = parseInt(compId, 10)  || 0;
        layerId = parseInt(layerId, 10) || 0;

        var comp = _lm_findComp(compId, compName);
        if (!comp) return "comp not found";

        // Open and activate the comp in the viewer
        comp.openInViewer();

        // Layer selection
        if ((layerName && layerName !== "") || layerId) {
            // Deselect all layers first
            for (var j = 1; j <= comp.numLayers; j++) {
                comp.layer(j).selected = false;
            }
            var targetLayer = _lm_findLayerInComp(comp, layerId, layerName);
            if (targetLayer) {
                targetLayer.selected = true;
                try { comp.time = targetLayer.inPoint; } catch (eTime) {}
            }
        }
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

/**
 * LM_getContext()
 *   Returns a JSON string describing the active project + active comp +
 *   first selected layer, with stable IDs if AE supports them (22.0+).
 *     {
 *       projectName, projectPath,        // .aep identity (path is null when unsaved)
 *       compName, layerName, labelIndex, // active comp + first selected layer
 *       compId, layerId
 *     }
 */
function LM_getContext() {
    try {
        var result = {
            projectName: null, projectPath: null,
            compName: null, layerName: null,
            labelIndex: 0,
            compId: 0, layerId: 0
        };
        if (!app.project) return JSON.stringify(result);

        // Project identity — used by the panel to show which .aep notes belong to
        // and to detect project switches between focus events.
        try {
            if (app.project.file) {
                result.projectPath = app.project.file.fsName || null;
                result.projectName = app.project.file.displayName ||
                                     app.project.file.name || null;
            } else {
                result.projectName = "Untitled Project";
                result.projectPath = null;
            }
        } catch (eProj) {}

        var item = app.project.activeItem;
        if (item && item instanceof CompItem) {
            result.compName = item.name;
            result.compId   = _lm_safeId(item) || 0;

            var sel = item.selectedLayers;
            if (sel && sel.length > 0) {
                result.layerName = sel[0].name;
                result.layerId   = _lm_safeId(sel[0]) || 0;
                try { result.labelIndex = sel[0].label; } catch (eLbl) {}
            }
        }
        return JSON.stringify(result);
    } catch (e) {
        return JSON.stringify({
            projectName: null, projectPath: null,
            compName: null, layerName: null,
            labelIndex: 0, compId: 0, layerId: 0,
            error: String(e)
        });
    }
}

/**
 * LM_updateNote(jsonString)
 *   Replaces an existing note (matched by id) with the supplied object.
 *   Used for color changes, checklist toggles, and any future inline edits.
 */
function LM_updateNote(jsonString) {
    try {
        if (!jsonString) return "error: empty payload";
        var incoming = JSON.parse(jsonString);
        if (!incoming || !incoming.id) return "error: missing id";

        var notes = _lm_getNotesArray();
        var found = false;
        for (var i = 0; i < notes.length; i++) {
            if (notes[i] && notes[i].id === incoming.id) {
                notes[i] = incoming;
                found = true;
                break;
            }
        }
        if (!found) return "error: not found";
        _lm_setNotesArray(notes);
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

/**
 * LM_reconcile()
 *   Walks all saved notes, tries to re-resolve each to its comp/layer using
 *   stored compId/layerId first, then name fallback. Heals drifted names,
 *   backfills IDs the first time we see a layer that now has one, and flags
 *   notes whose target is no longer in the project (orphaned).
 *   Reconciled notes are persisted back so healing is "write-once".
 *   Returns JSON: { notes: [...], healed: <n>, orphans: <n> }
 */
function LM_reconcile() {
    try {
        var notes = _lm_getNotesArray();
        var healed = 0, orphans = 0, changed = false;

        for (var i = 0; i < notes.length; i++) {
            var n = notes[i];
            if (!n) continue;
            var prevOrphan = n.orphaned === true;

            var comp = _lm_findComp(n.compId || 0, n.compName);
            if (!comp) {
                if (!prevOrphan) changed = true;
                n.orphaned = true;
                orphans++;
                continue;
            }

            // Heal comp fields
            var cid = _lm_safeId(comp);
            if (cid && n.compId !== cid)        { n.compId   = cid;        changed = true; healed++; }
            if (n.compName !== comp.name)       { n.compName = comp.name;  changed = true; healed++; }

            // Comp-level note (no layer attached) — done here
            if (!n.layerName && !n.layerId) {
                if (prevOrphan) changed = true;
                n.orphaned = false;
                continue;
            }

            var layer = _lm_findLayerInComp(comp, n.layerId || 0, n.layerName);
            if (!layer) {
                if (!prevOrphan) changed = true;
                n.orphaned = true;
                orphans++;
                continue;
            }

            var lid = _lm_safeId(layer);
            if (lid && n.layerId !== lid)       { n.layerId   = lid;        changed = true; healed++; }
            if (n.layerName !== layer.name)     { n.layerName = layer.name; changed = true; healed++; }
            try { if (typeof layer.label === "number") n.labelIndex = layer.label; } catch (eLbl) {}

            if (prevOrphan) changed = true;
            n.orphaned = false;
        }

        if (changed) _lm_setNotesArray(notes);

        return JSON.stringify({
            notes:   notes,
            healed:  healed,
            orphans: orphans
        });
    } catch (e) {
        return JSON.stringify({ notes: [], healed: 0, orphans: 0, error: String(e) });
    }
}

// --------------------------------------------------------------------------
// Layer markers — visible timeline cue for layers that carry notes
// --------------------------------------------------------------------------
function _lm_markerProp(layer) {
    try { return layer.property("Marker"); } catch (e) { return null; }
}

function _lm_findLMMarkerKey(markerProp) {
    if (!markerProp) return -1;
    try {
        for (var i = 1; i <= markerProp.numKeys; i++) {
            var mv = markerProp.keyValue(i);
            if (mv && mv.comment && mv.comment.indexOf(LM_MARKER_TAG) === 0) return i;
        }
    } catch (e) {}
    return -1;
}

/**
 * LM_markLayer(compId, layerId, compName, layerName)
 *   Adds a discreet timeline marker ("📝 LayerMemo") at the layer's inPoint
 *   if one isn't present already. No-op if the marker toggle is disabled.
 */
function LM_markLayer(compId, layerId, compName, layerName) {
    try {
        if (!_lm_markersEnabled()) return "skipped";
        compId  = parseInt(compId, 10)  || 0;
        layerId = parseInt(layerId, 10) || 0;

        var comp = _lm_findComp(compId, compName);
        if (!comp) return "comp not found";
        var layer = _lm_findLayerInComp(comp, layerId, layerName);
        if (!layer) return "layer not found";

        var mp = _lm_markerProp(layer);
        if (!mp) return "no marker prop";
        if (_lm_findLMMarkerKey(mp) !== -1) return "ok";   // already marked

        var t;
        try { t = layer.inPoint; } catch (e1) { t = 0; }
        var m = new MarkerValue(LM_MARKER_TAG);
        try { m.duration = 0; } catch (e2) {}
        mp.setValueAtTime(t, m);
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

/**
 * LM_unmarkLayer(compId, layerId, compName, layerName)
 *   Removes the LayerMemo marker (if any) from the layer. Safe to call even
 *   when no marker exists. Does not touch user-created markers.
 */
function LM_unmarkLayer(compId, layerId, compName, layerName) {
    try {
        compId  = parseInt(compId, 10)  || 0;
        layerId = parseInt(layerId, 10) || 0;

        var comp = _lm_findComp(compId, compName);
        if (!comp) return "ok";
        var layer = _lm_findLayerInComp(comp, layerId, layerName);
        if (!layer) return "ok";

        var mp = _lm_markerProp(layer);
        if (!mp) return "ok";
        // Remove in reverse so indices stay valid
        for (var i = mp.numKeys; i >= 1; i--) {
            var mv = mp.keyValue(i);
            if (mv && mv.comment && mv.comment.indexOf(LM_MARKER_TAG) === 0) {
                mp.removeKey(i);
            }
        }
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

// --------------------------------------------------------------------------
// Settings (panel preferences)
// --------------------------------------------------------------------------
function _lm_markersEnabled() {
    if (!_lm_haveSetting(LM_SECTION, "markers_enabled")) return true; // default ON
    return app.settings.getSetting(LM_SECTION, "markers_enabled") !== "0";
}

function LM_getSettings() {
    try {
        return JSON.stringify({
            markersEnabled: _lm_markersEnabled()
        });
    } catch (e) {
        return JSON.stringify({ markersEnabled: true });
    }
}

function LM_setMarkersEnabled(val) {
    try {
        var on = (val === true || val === "true" || val === "1" || val === 1);
        app.settings.saveSetting(LM_SECTION, "markers_enabled", on ? "1" : "0");
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

// --------------------------------------------------------------------------
// Legacy notes — migration helpers (opt-in, no auto-import)
// --------------------------------------------------------------------------

/**
 * LM_hasLegacyNotes()
 *   Reports whether the old global app.settings store has any notes left
 *   over from before per-project storage. Returns JSON {has, count}.
 */
function LM_hasLegacyNotes() {
    try {
        var raw = _lm_loadLegacyRawString();
        if (!raw) return JSON.stringify({ has: false, count: 0 });
        var arr;
        try { arr = JSON.parse(raw); } catch (e) { arr = []; }
        if (!arr || typeof arr.length !== "number") arr = [];
        return JSON.stringify({ has: arr.length > 0, count: arr.length });
    } catch (e) {
        return JSON.stringify({ has: false, count: 0, error: String(e) });
    }
}

/**
 * LM_importLegacyNotes(merge)
 *   Imports legacy global notes into the current project's storage.
 *     merge truthy → append to existing project notes (de-duped by id).
 *     merge falsy  → replace project notes (rare; not exposed in UI).
 *   Returns JSON {imported, total}.
 */
function LM_importLegacyNotes(merge) {
    try {
        var raw = _lm_loadLegacyRawString();
        if (!raw) return JSON.stringify({ imported: 0, total: 0 });
        var legacy;
        try { legacy = JSON.parse(raw); } catch (e) { legacy = []; }
        if (!legacy || typeof legacy.length !== "number") legacy = [];

        var doMerge = (merge === true || merge === "true" || merge === 1 || merge === "1");
        var current = doMerge ? _lm_getNotesArray() : [];

        var seen = {};
        for (var i = 0; i < current.length; i++) {
            if (current[i] && current[i].id) seen[current[i].id] = 1;
        }
        var imported = 0;
        for (var j = 0; j < legacy.length; j++) {
            var n = legacy[j];
            if (!n) continue;
            // Avoid id collisions when merging
            if (!n.id || seen[n.id]) {
                n.id = "lm_legacy_" + (new Date()).getTime() + "_" + j;
            }
            seen[n.id] = 1;
            current.push(n);
            imported++;
        }
        _lm_setNotesArray(current);
        return JSON.stringify({ imported: imported, total: current.length });
    } catch (e) {
        return JSON.stringify({ imported: 0, total: 0, error: String(e) });
    }
}

/**
 * LM_clearLegacyNotes()
 *   Wipes the legacy app.settings keys after a successful import so the
 *   "Import legacy global notes…" button no longer appears.
 */
function LM_clearLegacyNotes() {
    try {
        if (_lm_haveSetting(LM_SECTION, LM_KEY_COUNT)) {
            var prevCount = parseInt(
                app.settings.getSetting(LM_SECTION, LM_KEY_COUNT) || "0", 10
            );
            if (!isNaN(prevCount)) {
                for (var i = 0; i < prevCount; i++) {
                    var k = LM_KEY_PREFIX + i;
                    try { app.settings.saveSetting(LM_SECTION, k, ""); } catch (e) {}
                }
            }
            try { app.settings.saveSetting(LM_SECTION, LM_KEY_COUNT, "0"); } catch (e2) {}
        }
        if (_lm_haveSetting(LM_SECTION, "notes")) {
            try { app.settings.saveSetting(LM_SECTION, "notes", ""); } catch (e3) {}
        }
        return "ok";
    } catch (e) {
        return "error: " + (e && e.message ? e.message : String(e));
    }
}

// --------------------------------------------------------------------------
// Optional: surface functions on a namespace for cleanliness
// --------------------------------------------------------------------------
var LayerMemo = {
    saveNote:    LM_saveNote,
    getNotes:    LM_getNotes,
    deleteNote:  LM_deleteNote,
    resolveNote: LM_resolveNote,
    updateNote:  LM_updateNote,
    navigateTo:  LM_navigateTo,
    getContext:  LM_getContext,
    reconcile:           LM_reconcile,
    markLayer:           LM_markLayer,
    unmarkLayer:         LM_unmarkLayer,
    getSettings:         LM_getSettings,
    setMarkersEnabled:   LM_setMarkersEnabled,
    hasLegacyNotes:      LM_hasLegacyNotes,
    importLegacyNotes:   LM_importLegacyNotes,
    clearLegacyNotes:    LM_clearLegacyNotes
};

// Return something so the host include doesn't print "undefined".
"LayerMemo loaded";
