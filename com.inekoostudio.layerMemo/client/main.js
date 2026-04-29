/* ==========================================================================
   LayerMemo — main.js
   Inekoo Studio
   --------------------------------------------------------------------------
   Sticky-Notes inspired panel.
   Features:
     • Plain-text notes & checklist notes
     • Note color = current layer's AE label color (auto), user-overridable
     • Live composer color preview (== next-saved color)
     • Notes attached to the currently-selected layer get a left accent stripe
   ========================================================================== */

(function () {
    "use strict";

    var csInterface = new CSInterface();

    var LM_state = {
        notes: [],
        filter: "",
        context: { compName: null, layerName: null, labelIndex: 0 },
        composerColorOverride: null,   // null = auto (use layer label)
        composerChecklist: false
    };

    // ----------------------------------------------------------------------
    // Color system
    // ----------------------------------------------------------------------
    // AE layer.label index → color name (matches AE defaults).
    var LABEL_COLORS = {
        1: "red",       2: "yellow",    3: "aqua",     4: "pink",
        5: "lavender",  6: "peach",     7: "seafoam",  8: "blue",
        9: "green",    10: "purple",   11: "orange",  12: "brown",
       13: "fuchsia",  14: "cyan",     15: "sandstone", 16: "darkgreen"
    };

    // Tag → color (legacy fallback)
    var TAG_COLORS = {
        todo:   "yellow",
        client: "blue",
        bug:    "pink",
        done:   "green"
    };

    // Colors that need light (white) text
    var DARK_COLORS = {
        red: 1, blue: 1, green: 1, purple: 1, brown: 1,
        fuchsia: 1, darkgreen: 1, charcoal: 1
    };

    var COLOR_POOL = [
        "yellow", "blue", "pink", "green", "purple",
        "orange", "cyan", "gray", "charcoal"
    ];

    function tagHashColor(tag) {
        var h = 0;
        for (var i = 0; i < tag.length; i++) {
            h = ((h << 5) - h + tag.charCodeAt(i)) | 0;
        }
        return COLOR_POOL[Math.abs(h) % COLOR_POOL.length];
    }

    // Resolve a note's color: user override > label index > tag map > hashed tag > yellow
    function resolveNoteColor(note) {
        if (!note) return "yellow";
        if (note.color) return note.color;
        if (note.labelIndex && LABEL_COLORS[note.labelIndex]) {
            return LABEL_COLORS[note.labelIndex];
        }
        if (note.tag) {
            if (TAG_COLORS[note.tag]) return TAG_COLORS[note.tag];
            return tagHashColor(note.tag);
        }
        return "yellow";
    }

    function isDark(color) { return !!DARK_COLORS[color]; }

    // ----------------------------------------------------------------------
    // Tag normalisation
    // ----------------------------------------------------------------------
    function normalizeTag(raw) {
        if (!raw) return null;
        var t = String(raw).trim().toLowerCase().replace(/^#+/, "");
        t = t.replace(/[^a-z0-9_\-]+/g, "-").replace(/^-+|-+$/g, "");
        if (!t) return null;
        return t.slice(0, 24);
    }

    // ----------------------------------------------------------------------
    // DOM refs
    // ----------------------------------------------------------------------
    var els = {};
    function cacheEls() {
        els.statusDot     = document.getElementById("lm-status-dot");
        els.ctxComp       = document.getElementById("lm-ctx-comp");
        els.ctxLayer      = document.getElementById("lm-ctx-layer");
        els.composer      = document.getElementById("lm-composer");
        els.input         = document.getElementById("lm-note-input");
        els.tagInput      = document.getElementById("lm-tag-input");
        els.tagSuggest    = document.getElementById("lm-tag-suggestions");
        els.saveBtn       = document.getElementById("lm-save-btn");
        els.refreshBtn    = document.getElementById("lm-refresh-ctx");
        els.checklistBtn  = document.getElementById("lm-checklist-toggle");
        els.search        = document.getElementById("lm-search");
        els.list          = document.getElementById("lm-notes-list");
        els.empty         = document.getElementById("lm-empty");
        els.toast         = document.getElementById("lm-toast");
        els.footerText    = document.getElementById("lm-footer-text");
    }

    // ----------------------------------------------------------------------
    // Utilities
    // ----------------------------------------------------------------------
    function escHtml(s) {
        if (s === null || s === undefined) return "";
        return String(s)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }
    function jsxStr(value) {
        return JSON.stringify(String(value === undefined || value === null ? "" : value));
    }
    function timeAgo(unixSec) {
        if (!unixSec) return "";
        var diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
        if (diff < 60)        return diff + "s ago";
        if (diff < 3600)      return Math.floor(diff / 60) + "m ago";
        if (diff < 86400)     return Math.floor(diff / 3600) + "h ago";
        if (diff < 86400 * 7) return Math.floor(diff / 86400) + "d ago";
        return new Date(unixSec * 1000).toLocaleDateString();
    }

    var toastTimer = null;
    function toast(msg, kind) {
        if (!els.toast) return;
        els.toast.textContent = msg;
        els.toast.className = "lm-toast is-show" + (kind ? " is-" + kind : "");
        els.toast.hidden = false;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            els.toast.classList.remove("is-show");
        }, 2000);
    }

    function evalJSX(script, callback) {
        csInterface.evalScript(script, function (raw) {
            if (typeof callback === "function") callback(raw);
        });
    }
    function tryParseJSON(raw, fallback) {
        if (raw === undefined || raw === null) return fallback;
        if (raw === "EvalScript error.") return fallback;
        try { return JSON.parse(raw); } catch (e) { return fallback; }
    }

    // ----------------------------------------------------------------------
    // Public-ish API
    // ----------------------------------------------------------------------
    function LM_getContext(cb) {
        evalJSX("LM_getContext()", function (raw) {
            var ctx = tryParseJSON(raw, { compName: null, layerName: null, labelIndex: 0 });
            LM_state.context = {
                compName:   ctx && ctx.compName  ? ctx.compName  : null,
                layerName:  ctx && ctx.layerName ? ctx.layerName : null,
                labelIndex: ctx && typeof ctx.labelIndex === "number" ? ctx.labelIndex : 0
            };
            renderContext();
            renderComposer();          // composer color may have changed
            renderNotes();              // is-current highlight may have changed
            if (typeof cb === "function") cb(LM_state.context);
        });
    }

    function LM_loadNotes(cb) {
        evalJSX("LM_getNotes()", function (raw) {
            var notes = tryParseJSON(raw, []);
            if (!Array.isArray(notes)) notes = [];
            LM_state.notes = notes;
            refreshTagSuggestions();
            renderNotes();
            renderFooter();
            if (typeof cb === "function") cb(notes);
        });
    }

    function LM_saveNote() {
        var rawText = (els.input.value || "").trim();
        if (!rawText) {
            toast("Write something first", "error");
            els.input.focus();
            return;
        }
        var tag = normalizeTag(els.tagInput.value);

        var note = {
            id:        "lm_" + Date.now() + "_" + Math.floor(Math.random() * 1e6),
            compName:  LM_state.context.compName  || null,
            layerName: LM_state.context.layerName || null,
            labelIndex:LM_state.context.labelIndex || 0,
            text:      rawText,
            tag:       tag,
            color:     LM_state.composerColorOverride || null,
            type:      LM_state.composerChecklist ? "checklist" : "text",
            items:     null,
            createdAt: Math.floor(Date.now() / 1000),
            resolved:  false
        };

        if (note.type === "checklist") {
            note.items = rawText.split(/\r?\n/)
                .map(function (l) { return l.trim(); })
                .filter(function (l) { return l.length > 0; })
                .map(function (l) { return { text: l, done: false }; });
            if (!note.items.length) {
                toast("Add at least one line", "error");
                return;
            }
        }

        var script = "LM_saveNote(" + jsxStr(JSON.stringify(note)) + ")";
        els.saveBtn.disabled = true;
        evalJSX(script, function (raw) {
            els.saveBtn.disabled = false;
            if (raw === "ok") {
                els.input.value = "";
                els.tagInput.value = "";
                LM_state.composerColorOverride = null;   // back to auto for next note
                LM_state.composerChecklist = false;
                renderComposer();
                toast(note.type === "checklist" ? "Checklist saved" : "Note saved", "ok");
                LM_loadNotes();
            } else {
                toast("Save failed: " + (raw || "unknown"), "error");
            }
        });
    }

    function LM_deleteNote(id) {
        if (!id) return;
        evalJSX("LM_deleteNote(" + jsxStr(id) + ")", function (raw) {
            if (raw === "ok") { toast("Deleted", "ok"); LM_loadNotes(); }
            else { toast("Delete failed", "error"); }
        });
    }
    function LM_resolveNote(id) {
        if (!id) return;
        evalJSX("LM_resolveNote(" + jsxStr(id) + ")", function (raw) {
            if (raw === "ok") LM_loadNotes();
            else toast("Update failed", "error");
        });
    }
    function LM_navigateTo(compName, layerName) {
        if (!compName) return;
        var script = "LM_navigateTo(" + jsxStr(compName) + ", " + jsxStr(layerName || "") + ")";
        evalJSX(script, function (raw) {
            if (raw === "ok") LM_getContext();
            else if (raw === "comp not found") toast("Comp not found in project", "error");
            else toast("Navigation failed", "error");
        });
    }
    function LM_filterNotes(query) {
        LM_state.filter = (query || "").toLowerCase().trim();
        renderNotes();
    }

    // Generic note update (used for checklist toggles + color changes).
    function LM_updateNote(note, opts) {
        if (!note || !note.id) return;
        // Optimistic local update so the UI feels instant
        for (var i = 0; i < LM_state.notes.length; i++) {
            if (LM_state.notes[i].id === note.id) {
                LM_state.notes[i] = note;
                break;
            }
        }
        renderNotes();
        renderFooter();

        var script = "LM_updateNote(" + jsxStr(JSON.stringify(note)) + ")";
        evalJSX(script, function (raw) {
            if (raw !== "ok") {
                toast("Update failed", "error");
                LM_loadNotes();
            } else if (opts && opts.silent !== true) {
                // silent for fast toggles like checklist clicks
            }
        });
    }

    // ----------------------------------------------------------------------
    // Tag suggestions
    // ----------------------------------------------------------------------
    var BUILT_IN_TAGS = ["todo", "client", "bug", "done"];

    function refreshTagSuggestions() {
        var seen = {}, all = [];
        BUILT_IN_TAGS.forEach(function (t) { if (!seen[t]) { seen[t] = 1; all.push(t); } });
        for (var i = 0; i < LM_state.notes.length; i++) {
            var t = LM_state.notes[i] && LM_state.notes[i].tag;
            if (t && !seen[t]) { seen[t] = 1; all.push(t); }
        }
        var html = "";
        for (var k = 0; k < all.length; k++) {
            html += '<option value="' + escHtml(all[k]) + '"></option>';
        }
        els.tagSuggest.innerHTML = html;
    }

    // ----------------------------------------------------------------------
    // Rendering — context bar
    // ----------------------------------------------------------------------
    function renderContext() {
        var ctx = LM_state.context;
        if (ctx.compName) {
            els.ctxComp.textContent = ctx.compName;
            els.ctxComp.title = ctx.compName;
            els.statusDot.classList.add("is-on");
        } else {
            els.ctxComp.textContent = "No active comp";
            els.ctxComp.title = "";
            els.statusDot.classList.remove("is-on");
        }
        if (ctx.layerName) {
            els.ctxLayer.textContent = ctx.layerName;
            els.ctxLayer.title = ctx.layerName;
        } else {
            els.ctxLayer.textContent = "No layer selected";
            els.ctxLayer.title = "";
        }
    }

    // ----------------------------------------------------------------------
    // Rendering — composer (color preview, checklist state, swatch selection)
    // ----------------------------------------------------------------------
    function activeComposerColor() {
        if (LM_state.composerColorOverride) return LM_state.composerColorOverride;
        var idx = LM_state.context.labelIndex;
        if (idx && LABEL_COLORS[idx]) return LABEL_COLORS[idx];
        return "yellow";
    }

    function renderComposer() {
        var color = activeComposerColor();
        // Reset previous color- and text- classes
        els.composer.className = "lm-composer color-" + color +
                                 (isDark(color) ? " text-light" : "");
        // Mark selected swatch
        var swatches = els.composer.querySelectorAll(".lm-swatch");
        for (var i = 0; i < swatches.length; i++) {
            var c = swatches[i].getAttribute("data-color");
            var match = (LM_state.composerColorOverride === null && c === "")
                     || (LM_state.composerColorOverride && c === LM_state.composerColorOverride);
            swatches[i].classList.toggle("is-selected", !!match);
        }
        // Checklist button state
        els.checklistBtn.setAttribute(
            "aria-pressed",
            LM_state.composerChecklist ? "true" : "false"
        );
        els.checklistBtn.textContent =
            (LM_state.composerChecklist ? "☑" : "☐") + " Checklist";
        // Placeholder hint
        els.input.placeholder = LM_state.composerChecklist
            ? "One item per line..."
            : "Take a note for this layer...";
    }

    // ----------------------------------------------------------------------
    // Rendering — notes list
    // ----------------------------------------------------------------------
    function noteMatchesFilter(note, q) {
        if (!q) return true;
        var inItems = false;
        if (note.items && note.items.length) {
            for (var i = 0; i < note.items.length; i++) {
                if (note.items[i].text && note.items[i].text.toLowerCase().indexOf(q) !== -1) {
                    inItems = true; break;
                }
            }
        }
        return (
            inItems ||
            (note.text     && note.text.toLowerCase().indexOf(q) !== -1) ||
            (note.compName && note.compName.toLowerCase().indexOf(q) !== -1) ||
            (note.layerName&& note.layerName.toLowerCase().indexOf(q) !== -1) ||
            (note.tag      && ("#" + note.tag).toLowerCase().indexOf(q) !== -1)
        );
    }

    function isCurrentSelection(note) {
        var c = LM_state.context;
        if (!c.compName || !note.compName) return false;
        if (note.compName !== c.compName) return false;
        // If the note has no layer, match if user has no layer selected either
        if (!note.layerName) return !c.layerName;
        return note.layerName === c.layerName;
    }

    function renderNotes() {
        var q = LM_state.filter;
        var sorted = LM_state.notes.slice().sort(function (a, b) {
            return (b.createdAt || 0) - (a.createdAt || 0);
        });
        var visible = sorted.filter(function (n) { return noteMatchesFilter(n, q); });

        if (!visible.length) {
            els.list.innerHTML = "";
            els.empty.hidden = false;
            els.empty.querySelector("p").textContent =
                LM_state.notes.length === 0 ? "No notes yet." : "No notes match your search.";
            return;
        }
        els.empty.hidden = true;

        var html = "";
        for (var i = 0; i < visible.length; i++) html += renderNoteCard(visible[i]);
        els.list.innerHTML = html;
    }

    function renderNoteCard(n) {
        var color = resolveNoteColor(n);
        var darkText = isDark(color);
        var classes = "lm-note color-" + color +
                      (darkText ? " text-light" : "") +
                      (n.resolved ? " is-resolved" : "") +
                      (isCurrentSelection(n) ? " is-current" : "");

        var resolveTitle = n.resolved ? "Mark as open" : "Mark as resolved";
        var resolveGlyph = n.resolved ? "↺" : "✓";

        var bodyHtml;
        if (n.type === "checklist" && n.items && n.items.length) {
            bodyHtml = '<ul class="lm-checklist">';
            for (var i = 0; i < n.items.length; i++) {
                var it = n.items[i];
                bodyHtml += '<li class="lm-checkitem' + (it.done ? " done" : "") + '" ' +
                                'data-testid="lm-checkitem">' +
                                '<input type="checkbox" data-action="check" ' +
                                       'data-idx="' + i + '"' +
                                       (it.done ? " checked" : "") + '>' +
                                '<span>' + escHtml(it.text) + '</span>' +
                            '</li>';
            }
            bodyHtml += "</ul>";
        } else {
            bodyHtml = '<div class="lm-note-text">' + escHtml(n.text || "") + '</div>';
        }

        var compHtml = n.compName
            ? '<span class="lm-note-comp" title="' + escHtml(n.compName) + '">' + escHtml(n.compName) + '</span>'
            : '<span class="lm-note-comp" style="opacity:0.5">no comp</span>';
        var layerHtml = n.layerName
            ? '<span class="lm-note-layer" title="' + escHtml(n.layerName) + '">› ' + escHtml(n.layerName) + '</span>'
            : '';
        var tagHtml = n.tag
            ? '<span class="lm-note-tag">#' + escHtml(n.tag) + '</span>'
            : '';

        // Per-note color picker (hidden until palette btn pressed)
        var pickerHtml = '<div class="lm-note-picker" data-testid="lm-note-picker">' +
            COLOR_PICKER_SWATCHES.map(function (c) {
                var sel = (color === c) ? " is-selected" : "";
                return '<button class="lm-swatch color-' + c + sel + '" ' +
                              'data-action="recolor" data-color="' + c + '" ' +
                              'title="' + c + '"></button>';
            }).join("") + '</div>';

        return (
            '<article class="' + classes + '" ' +
                'data-id="' + escHtml(n.id) + '" ' +
                'data-comp="' + escHtml(n.compName || "") + '" ' +
                'data-layer="' + escHtml(n.layerName || "") + '" ' +
                'data-testid="lm-note-card">' +
                bodyHtml +
                '<div class="lm-note-meta">' +
                    compHtml + layerHtml + tagHtml +
                    '<span class="lm-note-time">' + escHtml(timeAgo(n.createdAt)) + '</span>' +
                '</div>' +
                pickerHtml +
                '<div class="lm-note-bottom">' +
                    '<span class="lm-note-hint">→ Navigate</span>' +
                    '<button class="lm-icon-btn" data-action="palette" ' +
                            'title="Change color" data-testid="lm-note-palette">●</button>' +
                    '<button class="lm-icon-btn" data-action="resolve" ' +
                            'title="' + resolveTitle + '" data-testid="lm-note-resolve">' + resolveGlyph + '</button>' +
                    '<button class="lm-icon-btn" data-action="delete" ' +
                            'title="Delete note" data-testid="lm-note-delete">×</button>' +
                '</div>' +
            '</article>'
        );
    }

    // Per-note picker palette (kept tighter than the composer's full row)
    var COLOR_PICKER_SWATCHES = [
        "yellow", "blue", "pink", "green", "purple",
        "orange", "cyan", "lavender", "peach", "seafoam",
        "red", "fuchsia", "sandstone", "darkgreen", "brown",
        "gray", "charcoal"
    ];

    function renderFooter() {
        var total = LM_state.notes.length;
        var resolved = 0;
        for (var i = 0; i < total; i++) if (LM_state.notes[i].resolved) resolved++;
        var open = total - resolved;
        if (total === 0) {
            els.footerText.textContent = "0 notes";
        } else {
            els.footerText.textContent =
                total + (total === 1 ? " note · " : " notes · ") +
                open + " open · " + resolved + " resolved";
        }
    }

    // ----------------------------------------------------------------------
    // Event wiring
    // ----------------------------------------------------------------------
    function attachListeners() {
        els.saveBtn.addEventListener("click", LM_saveNote);

        els.input.addEventListener("keydown", function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                LM_saveNote();
            }
        });
        els.tagInput.addEventListener("keydown", function (e) {
            if (e.key === "Enter") { e.preventDefault(); LM_saveNote(); }
        });

        els.refreshBtn.addEventListener("click", function () {
            LM_getContext();
            toast("Context refreshed", "ok");
        });

        els.checklistBtn.addEventListener("click", function () {
            LM_state.composerChecklist = !LM_state.composerChecklist;
            renderComposer();
            els.input.focus();
        });

        // Composer swatch clicks
        els.composer.addEventListener("click", function (e) {
            var sw = e.target.closest && e.target.closest(".lm-swatch");
            if (!sw) return;
            e.preventDefault();
            var c = sw.getAttribute("data-color");
            LM_state.composerColorOverride = c ? c : null;   // "" = auto
            renderComposer();
        });

        els.search.addEventListener("input", function (e) {
            LM_filterNotes(e.target.value);
        });

        // Notes list — delegated clicks
        els.list.addEventListener("click", function (e) {
            var card = e.target.closest && e.target.closest(".lm-note");
            if (!card) return;
            var id = card.getAttribute("data-id");
            var note = findNote(id);
            if (!note) return;

            var actionEl = e.target.closest && e.target.closest("[data-action]");
            if (actionEl) {
                var action = actionEl.getAttribute("data-action");

                if (action === "delete")  { e.stopPropagation(); LM_deleteNote(id); return; }
                if (action === "resolve") { e.stopPropagation(); LM_resolveNote(id); return; }

                if (action === "palette") {
                    e.stopPropagation();
                    // Close any other open pickers
                    var open = els.list.querySelectorAll(".lm-note.is-picking");
                    for (var i = 0; i < open.length; i++) {
                        if (open[i] !== card) open[i].classList.remove("is-picking");
                    }
                    card.classList.toggle("is-picking");
                    return;
                }

                if (action === "recolor") {
                    e.stopPropagation();
                    var newColor = actionEl.getAttribute("data-color");
                    var updated = JSON.parse(JSON.stringify(note));
                    updated.color = newColor;
                    LM_updateNote(updated);
                    card.classList.remove("is-picking");
                    return;
                }

                if (action === "check") {
                    e.stopPropagation();
                    var idx = parseInt(actionEl.getAttribute("data-idx"), 10);
                    if (isNaN(idx) || !note.items || !note.items[idx]) return;
                    var n2 = JSON.parse(JSON.stringify(note));
                    n2.items[idx].done = !n2.items[idx].done;
                    LM_updateNote(n2, { silent: true });
                    return;
                }
            }

            // Tap on the body of the card → navigate
            LM_navigateTo(card.getAttribute("data-comp"), card.getAttribute("data-layer"));
        });

        // Click outside any open picker → close it
        document.addEventListener("click", function (e) {
            if (e.target.closest && e.target.closest(".lm-note")) return;
            var open = els.list.querySelectorAll(".lm-note.is-picking");
            for (var i = 0; i < open.length; i++) open[i].classList.remove("is-picking");
        });

        window.addEventListener("focus", function () { LM_getContext(); });
    }

    function findNote(id) {
        for (var i = 0; i < LM_state.notes.length; i++) {
            if (LM_state.notes[i].id === id) return LM_state.notes[i];
        }
        return null;
    }

    // ----------------------------------------------------------------------
    // Bootstrap
    // ----------------------------------------------------------------------
    function init() {
        cacheEls();
        attachListeners();
        renderComposer();   // initial color preview
        try {
            csInterface.addEventListener(
                "com.adobe.csxs.events.ThemeColorChanged",
                function () { /* fixed dark list pane */ }
            );
        } catch (e) { /* ignore */ }
        LM_getContext(function () { LM_loadNotes(); });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }

    // Debug exposure
    window.LayerMemo = {
        loadNotes:   LM_loadNotes,
        saveNote:    LM_saveNote,
        deleteNote:  LM_deleteNote,
        resolveNote: LM_resolveNote,
        updateNote:  LM_updateNote,
        navigateTo:  LM_navigateTo,
        filterNotes: LM_filterNotes,
        getContext:  LM_getContext,
        state:       LM_state
    };
})();
