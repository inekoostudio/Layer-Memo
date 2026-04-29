/* ==========================================================================
   LayerMemo — layerMemo.jsx
   Inekoo Studio
   --------------------------------------------------------------------------
   ExtendScript host for the LayerMemo CEP panel.
   Persists notes inside the .aep project file via app.settings.

   Storage strategy:
     app.settings section: "LayerMemo"
       "notes_count" : number of chunk keys
       "notes_0"     : first JSON chunk
       "notes_1"     : second JSON chunk
       ...
     A single chunk is capped at LM_CHUNK_SIZE characters to stay well below
     any per-key limits in app.settings.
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
var LM_SECTION    = "LayerMemo";
var LM_KEY_COUNT  = "notes_count";
var LM_KEY_PREFIX = "notes_";
var LM_CHUNK_SIZE = 7500; // safe under ~8000-char per-key advisory

// --------------------------------------------------------------------------
// Internal helpers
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

function _lm_loadRawNotesString() {
    if (!_lm_haveSetting(LM_SECTION, LM_KEY_COUNT)) {
        // Backward-compat: try a single legacy "notes" key
        if (_lm_haveSetting(LM_SECTION, "notes")) {
            return app.settings.getSetting(LM_SECTION, "notes") || "";
        }
        return "";
    }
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

function _lm_saveRawNotesString(jsonString) {
    // Wipe any previous chunks (best-effort)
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
    }
    // Legacy single-key cleanup
    if (_lm_haveSetting(LM_SECTION, "notes")) {
        try { app.settings.saveSetting(LM_SECTION, "notes", ""); } catch (e) {}
    }

    if (!jsonString) jsonString = "[]";
    var total = jsonString.length;
    var chunks = Math.max(1, Math.ceil(total / LM_CHUNK_SIZE));
    for (var c = 0; c < chunks; c++) {
        var slice = jsonString.substr(c * LM_CHUNK_SIZE, LM_CHUNK_SIZE);
        app.settings.saveSetting(LM_SECTION, LM_KEY_PREFIX + c, slice);
    }
    app.settings.saveSetting(LM_SECTION, LM_KEY_COUNT, String(chunks));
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
    _lm_saveRawNotesString(json);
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
 * LM_navigateTo(compName, layerName)
 *   Opens the comp in the viewer and selects the named layer.
 */
function LM_navigateTo(compName, layerName) {
    try {
        if (!compName) return "error: missing compName";
        if (!app.project) return "error: no project";

        var comp = null;
        for (var i = 1; i <= app.project.numItems; i++) {
            var it = app.project.item(i);
            if (it instanceof CompItem && it.name === compName) {
                comp = it;
                break;
            }
        }
        if (!comp) return "comp not found";

        // Open and activate the comp in the viewer
        comp.openInViewer();

        // Layer selection
        if (layerName && layerName !== "") {
            // Deselect all layers first
            for (var j = 1; j <= comp.numLayers; j++) {
                comp.layer(j).selected = false;
            }
            var targetLayer = null;
            for (var k = 1; k <= comp.numLayers; k++) {
                if (comp.layer(k).name === layerName) {
                    targetLayer = comp.layer(k);
                    break;
                }
            }
            if (targetLayer) {
                targetLayer.selected = true;
                // Move CTI to layer in-point so user lands somewhere meaningful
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
 *   Returns a JSON string with the active comp + first selected layer + the
 *   layer's AE label index (0..16, where 0 = "None"):
 *     { "compName": "Main_v3", "layerName": "BG_Gradient", "labelIndex": 8 }
 *   Layer-related fields may be null / 0 if nothing is selected.
 */
function LM_getContext() {
    try {
        var result = { compName: null, layerName: null, labelIndex: 0 };
        if (!app.project) return JSON.stringify(result);

        var item = app.project.activeItem;
        if (item && item instanceof CompItem) {
            result.compName = item.name;
            var sel = item.selectedLayers;
            if (sel && sel.length > 0) {
                result.layerName = sel[0].name;
                try {
                    // layer.label returns an integer 0..16 in After Effects
                    result.labelIndex = sel[0].label;
                } catch (eLbl) {
                    result.labelIndex = 0;
                }
            }
        }
        return JSON.stringify(result);
    } catch (e) {
        return JSON.stringify({
            compName: null, layerName: null, labelIndex: 0, error: String(e)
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
    getContext:  LM_getContext
};

// Return something so the host include doesn't print "undefined".
"LayerMemo loaded";
