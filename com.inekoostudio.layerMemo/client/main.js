/* ==========================================================================
   LayerMemo — main.js
   Inekoo Studio
   --------------------------------------------------------------------------
   Front-end logic for the LayerMemo CEP panel.
   Communicates with host/layerMemo.jsx via CSInterface.evalScript.
   ========================================================================== */

(function () {
    "use strict";

    // ----------------------------------------------------------------------
    // CSInterface bootstrap
    // ----------------------------------------------------------------------
    var csInterface = new CSInterface();

    // In-memory cache of all notes (rendered list reflects this + filter)
    var LM_state = {
        notes: [],
        filter: "",
        context: { compName: null, layerName: null }
    };

    // ----------------------------------------------------------------------
    // DOM references
    // ----------------------------------------------------------------------
    var els = {};
    function cacheEls() {
        els.statusDot = document.getElementById("lm-status-dot");
        els.ctxComp   = document.getElementById("lm-ctx-comp");
        els.ctxLayer  = document.getElementById("lm-ctx-layer");
        els.input     = document.getElementById("lm-note-input");
        els.tagSel    = document.getElementById("lm-tag-select");
        els.saveBtn   = document.getElementById("lm-save-btn");
        els.refreshBtn= document.getElementById("lm-refresh-ctx");
        els.search    = document.getElementById("lm-search");
        els.list      = document.getElementById("lm-notes-list");
        els.empty     = document.getElementById("lm-empty");
        els.toast     = document.getElementById("lm-toast");
        els.statTotal = document.getElementById("lm-stat-total");
        els.statOpen  = document.getElementById("lm-stat-open");
        els.statTodo  = document.getElementById("lm-stat-todo");
        els.statResolved = document.getElementById("lm-stat-resolved");
    }

    // ----------------------------------------------------------------------
    // Utilities
    // ----------------------------------------------------------------------
    function escHtml(s) {
        if (s === null || s === undefined) return "";
        return String(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    // Escape a string for safe injection inside an ExtendScript single-quoted literal.
    // We then JSON.parse it on the JSX side.
    function jsxStr(value) {
        return JSON.stringify(String(value === undefined || value === null ? "" : value));
    }

    function timeAgo(unixSec) {
        if (!unixSec) return "";
        var now  = Math.floor(Date.now() / 1000);
        var diff = Math.max(0, now - unixSec);
        if (diff < 60)        return diff + "s ago";
        if (diff < 3600)      return Math.floor(diff / 60) + "m ago";
        if (diff < 86400)     return Math.floor(diff / 3600) + "h ago";
        if (diff < 86400 * 7) return Math.floor(diff / 86400) + "d ago";
        var d = new Date(unixSec * 1000);
        return d.toLocaleDateString();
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

    // Wrap evalScript in a Promise-like callback handler.
    function evalJSX(script, callback) {
        csInterface.evalScript(script, function (raw) {
            // raw is always a string. "EvalScript error." indicates JSX-side failure.
            if (typeof callback === "function") callback(raw);
        });
    }

    function tryParseJSON(raw, fallback) {
        if (raw === undefined || raw === null) return fallback;
        if (raw === "EvalScript error.") return fallback;
        try {
            return JSON.parse(raw);
        } catch (e) {
            return fallback;
        }
    }

    // ----------------------------------------------------------------------
    // Public-ish API (LM_*) — called on load and from event handlers
    // ----------------------------------------------------------------------

    // LM_getContext — read active comp + selected layer from AE
    function LM_getContext(cb) {
        evalJSX("LM_getContext()", function (raw) {
            var ctx = tryParseJSON(raw, { compName: null, layerName: null, error: "parse" });
            LM_state.context = {
                compName:  ctx && ctx.compName  ? ctx.compName  : null,
                layerName: ctx && ctx.layerName ? ctx.layerName : null
            };
            renderContext();
            if (typeof cb === "function") cb(LM_state.context);
        });
    }

    // LM_loadNotes — pull all notes from AE settings into state
    function LM_loadNotes(cb) {
        evalJSX("LM_getNotes()", function (raw) {
            var notes = tryParseJSON(raw, []);
            if (!Array.isArray(notes)) notes = [];
            LM_state.notes = notes;
            renderNotes();
            renderStats();
            if (typeof cb === "function") cb(notes);
        });
    }

    // LM_saveNote — read textarea + tag + context, persist to AE
    function LM_saveNote() {
        var text = (els.input.value || "").trim();
        if (!text) {
            toast("Write something first", "error");
            els.input.focus();
            return;
        }

        var note = {
            id:        "lm_" + Date.now() + "_" + Math.floor(Math.random() * 1e6),
            compName:  LM_state.context.compName  || null,
            layerName: LM_state.context.layerName || null,
            text:      text,
            tag:       els.tagSel.value || null,
            createdAt: Math.floor(Date.now() / 1000),
            resolved:  false
        };

        var script = "LM_saveNote(" + jsxStr(JSON.stringify(note)) + ")";
        els.saveBtn.disabled = true;

        evalJSX(script, function (raw) {
            els.saveBtn.disabled = false;
            if (raw === "ok") {
                els.input.value = "";
                els.tagSel.value = "";
                toast("Note saved", "ok");
                LM_loadNotes();
            } else {
                toast("Save failed: " + (raw || "unknown"), "error");
            }
        });
    }

    // LM_deleteNote — remove a note by id
    function LM_deleteNote(id) {
        if (!id) return;
        var script = "LM_deleteNote(" + jsxStr(id) + ")";
        evalJSX(script, function (raw) {
            if (raw === "ok") {
                toast("Deleted", "ok");
                LM_loadNotes();
            } else {
                toast("Delete failed", "error");
            }
        });
    }

    // LM_resolveNote — toggle resolved flag
    function LM_resolveNote(id) {
        if (!id) return;
        var script = "LM_resolveNote(" + jsxStr(id) + ")";
        evalJSX(script, function (raw) {
            if (raw === "ok") {
                LM_loadNotes();
            } else {
                toast("Update failed", "error");
            }
        });
    }

    // LM_navigateTo — jump to comp + select layer
    function LM_navigateTo(compName, layerName) {
        if (!compName) return;
        var script = "LM_navigateTo(" +
            jsxStr(compName) + ", " +
            jsxStr(layerName || "") +
        ")";
        evalJSX(script, function (raw) {
            if (raw === "ok") {
                // Refresh context (active comp/layer probably changed)
                LM_getContext();
            } else if (raw === "comp not found") {
                toast("Comp not found in project", "error");
            } else {
                toast("Navigation failed", "error");
            }
        });
    }

    // LM_filterNotes — client-side filter
    function LM_filterNotes(query) {
        LM_state.filter = (query || "").toLowerCase().trim();
        renderNotes();
    }

    // ----------------------------------------------------------------------
    // Rendering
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

    function noteMatchesFilter(note, q) {
        if (!q) return true;
        return (
            (note.text     && note.text.toLowerCase().indexOf(q) !== -1) ||
            (note.compName && note.compName.toLowerCase().indexOf(q) !== -1) ||
            (note.layerName&& note.layerName.toLowerCase().indexOf(q) !== -1) ||
            (note.tag      && ("#" + note.tag).toLowerCase().indexOf(q) !== -1)
        );
    }

    function renderNotes() {
        var q = LM_state.filter;
        // Sort: most recent first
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
        for (var i = 0; i < visible.length; i++) {
            html += renderNoteCard(visible[i]);
        }
        els.list.innerHTML = html;

        // Wire up handlers (event delegation on click)
        // Done once via attachListeners; per-card data-* are handled there.
    }

    function renderNoteCard(n) {
        var tagKey   = n.tag || "none";
        var tagLabel = n.tag ? "#" + n.tag : "no tag";
        var resolvedCls = n.resolved ? " is-resolved" : "";
        var resolveTitle= n.resolved ? "Mark as open" : "Mark as resolved";
        var resolveGlyph= n.resolved ? "↺" : "✓";

        var layerHtml = "";
        if (n.layerName) {
            layerHtml = '<span class="lm-note-layer" title="' + escHtml(n.layerName) + '">' +
                          '<span class="lm-note-layer-arrow">›</span>' +
                          escHtml(n.layerName) +
                        '</span>';
        }

        return (
            '<article class="lm-note' + resolvedCls + '" ' +
                'data-id="' + escHtml(n.id) + '" ' +
                'data-comp="' + escHtml(n.compName || "") + '" ' +
                'data-layer="' + escHtml(n.layerName || "") + '" ' +
                'data-testid="lm-note-card">' +
                '<div class="lm-note-top">' +
                    '<span class="lm-note-comp" title="' + escHtml(n.compName || "") + '">' +
                        escHtml(n.compName || "no comp") +
                    '</span>' +
                    layerHtml +
                    '<span class="lm-note-tag tag-' + escHtml(tagKey) + '">' +
                        escHtml(tagLabel) +
                    '</span>' +
                '</div>' +
                '<div class="lm-note-text">' + escHtml(n.text || "") + '</div>' +
                '<div class="lm-note-bottom">' +
                    '<span class="lm-note-time">' + escHtml(timeAgo(n.createdAt)) + '</span>' +
                    '<span class="lm-note-hint">→ Navigate</span>' +
                    '<div class="lm-note-actions">' +
                        '<button class="lm-icon-btn is-resolve" data-action="resolve" ' +
                                'title="' + resolveTitle + '" ' +
                                'data-testid="lm-note-resolve">' + resolveGlyph + '</button>' +
                        '<button class="lm-icon-btn is-delete" data-action="delete" ' +
                                'title="Delete note" ' +
                                'data-testid="lm-note-delete">×</button>' +
                    '</div>' +
                '</div>' +
            '</article>'
        );
    }

    function renderStats() {
        var total = LM_state.notes.length;
        var resolved = 0, todo = 0;
        for (var i = 0; i < LM_state.notes.length; i++) {
            var n = LM_state.notes[i];
            if (n.resolved) resolved++;
            if (n.tag === "todo" && !n.resolved) todo++;
        }
        var open = total - resolved;
        els.statTotal.textContent    = total;
        els.statOpen.textContent     = open;
        els.statTodo.textContent     = todo;
        els.statResolved.textContent = resolved;
    }

    // ----------------------------------------------------------------------
    // Event wiring
    // ----------------------------------------------------------------------
    function attachListeners() {
        els.saveBtn.addEventListener("click", LM_saveNote);

        els.input.addEventListener("keydown", function (e) {
            // Ctrl/Cmd + Enter to save quickly
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                LM_saveNote();
            }
        });

        els.refreshBtn.addEventListener("click", function () {
            LM_getContext();
            toast("Context refreshed", "ok");
        });

        els.search.addEventListener("input", function (e) {
            LM_filterNotes(e.target.value);
        });

        // Event delegation on the notes list
        els.list.addEventListener("click", function (e) {
            var actionBtn = e.target.closest && e.target.closest("[data-action]");
            var card      = e.target.closest && e.target.closest(".lm-note");
            if (!card) return;
            var id        = card.getAttribute("data-id");
            var compName  = card.getAttribute("data-comp");
            var layerName = card.getAttribute("data-layer");

            if (actionBtn) {
                e.stopPropagation();
                var action = actionBtn.getAttribute("data-action");
                if (action === "delete")  LM_deleteNote(id);
                if (action === "resolve") LM_resolveNote(id);
                return;
            }
            // Click on body of card -> navigate
            LM_navigateTo(compName, layerName);
        });

        // Refresh context when panel regains focus (user came back from AE)
        window.addEventListener("focus", function () {
            LM_getContext();
        });
    }

    // ----------------------------------------------------------------------
    // Bootstrap on panel load
    // ----------------------------------------------------------------------
    function init() {
        cacheEls();
        attachListeners();

        // Apply host theme color (best-effort) — keeps panel dark regardless,
        // but lets us play nicely if the host tells us something useful.
        try {
            csInterface.addEventListener(
                "com.adobe.csxs.events.ThemeColorChanged",
                function () { /* no-op: we use a fixed dark theme */ }
            );
        } catch (e) { /* ignore */ }

        LM_getContext(function () {
            LM_loadNotes();
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }

    // Expose for debugging in CEF devtools
    window.LayerMemo = {
        loadNotes:    LM_loadNotes,
        saveNote:     LM_saveNote,
        deleteNote:   LM_deleteNote,
        resolveNote:  LM_resolveNote,
        navigateTo:   LM_navigateTo,
        filterNotes:  LM_filterNotes,
        getContext:   LM_getContext,
        state:        LM_state
    };
})();
