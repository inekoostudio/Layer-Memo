/* ==========================================================================
   LayerMemo — main.js
   Inekoo Studio
   --------------------------------------------------------------------------
   Front-end logic for the LayerMemo CEP panel (Sticky-Notes inspired UI).
   Communicates with host/layerMemo.jsx via CSInterface.evalScript.
   ========================================================================== */

(function () {
    "use strict";

    // ----------------------------------------------------------------------
    // CSInterface bootstrap
    // ----------------------------------------------------------------------
    var csInterface = new CSInterface();

    var LM_state = {
        notes: [],
        filter: "",
        context: { compName: null, layerName: null }
    };

    // ----------------------------------------------------------------------
    // Tag → sticky-note color
    // ----------------------------------------------------------------------
    var TAG_COLORS = {
        todo:   "yellow",
        client: "blue",
        bug:    "pink",
        done:   "green"
    };
    // Palette for hashed (custom) tags
    var COLOR_POOL = ["yellow", "blue", "pink", "green", "purple", "gray", "charcoal"];

    function tagColor(tag) {
        if (!tag) return "yellow"; // untagged notes look like classic Sticky Notes
        var key = String(tag).toLowerCase();
        if (TAG_COLORS[key]) return TAG_COLORS[key];
        // Deterministic hash → pool index
        var h = 0;
        for (var i = 0; i < key.length; i++) {
            h = ((h << 5) - h + key.charCodeAt(i)) | 0;
        }
        return COLOR_POOL[Math.abs(h) % COLOR_POOL.length];
    }

    // Clean a user-typed tag: lowercase, strip leading #, keep [a-z0-9-_], max 24 chars.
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
        els.statusDot   = document.getElementById("lm-status-dot");
        els.ctxComp     = document.getElementById("lm-ctx-comp");
        els.ctxLayer    = document.getElementById("lm-ctx-layer");
        els.input       = document.getElementById("lm-note-input");
        els.tagInput    = document.getElementById("lm-tag-input");
        els.tagSuggest  = document.getElementById("lm-tag-suggestions");
        els.saveBtn     = document.getElementById("lm-save-btn");
        els.refreshBtn  = document.getElementById("lm-refresh-ctx");
        els.search      = document.getElementById("lm-search");
        els.list        = document.getElementById("lm-notes-list");
        els.empty       = document.getElementById("lm-empty");
        els.toast       = document.getElementById("lm-toast");
        els.footerText  = document.getElementById("lm-footer-text");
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
            var ctx = tryParseJSON(raw, { compName: null, layerName: null });
            LM_state.context = {
                compName:  ctx && ctx.compName  ? ctx.compName  : null,
                layerName: ctx && ctx.layerName ? ctx.layerName : null
            };
            renderContext();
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
        var text = (els.input.value || "").trim();
        if (!text) {
            toast("Write something first", "error");
            els.input.focus();
            return;
        }
        var tag = normalizeTag(els.tagInput.value);

        var note = {
            id:        "lm_" + Date.now() + "_" + Math.floor(Math.random() * 1e6),
            compName:  LM_state.context.compName  || null,
            layerName: LM_state.context.layerName || null,
            text:      text,
            tag:       tag,                                  // free-form custom tag
            createdAt: Math.floor(Date.now() / 1000),
            resolved:  false
        };

        var script = "LM_saveNote(" + jsxStr(JSON.stringify(note)) + ")";
        els.saveBtn.disabled = true;
        evalJSX(script, function (raw) {
            els.saveBtn.disabled = false;
            if (raw === "ok") {
                els.input.value = "";
                els.tagInput.value = "";
                toast("Note saved", "ok");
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

    // ----------------------------------------------------------------------
    // Tag suggestions (built-ins + user-created)
    // ----------------------------------------------------------------------
    var BUILT_IN_TAGS = ["todo", "client", "bug", "done"];

    function refreshTagSuggestions() {
        var seen = {};
        var all = [];
        for (var i = 0; i < BUILT_IN_TAGS.length; i++) {
            var b = BUILT_IN_TAGS[i];
            if (!seen[b]) { seen[b] = true; all.push(b); }
        }
        for (var j = 0; j < LM_state.notes.length; j++) {
            var t = LM_state.notes[j] && LM_state.notes[j].tag;
            if (t && !seen[t]) { seen[t] = true; all.push(t); }
        }
        var html = "";
        for (var k = 0; k < all.length; k++) {
            html += '<option value="' + escHtml(all[k]) + '"></option>';
        }
        els.tagSuggest.innerHTML = html;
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
        var color = tagColor(n.tag);
        var resolvedCls = n.resolved ? " is-resolved" : "";
        var resolveTitle = n.resolved ? "Mark as open" : "Mark as resolved";
        var resolveGlyph = n.resolved ? "↺" : "✓";

        var compHtml = n.compName
            ? '<span class="lm-note-comp" title="' + escHtml(n.compName) + '">' + escHtml(n.compName) + '</span>'
            : '<span class="lm-note-comp" style="opacity:0.5">no comp</span>';
        var layerHtml = n.layerName
            ? '<span class="lm-note-layer" title="' + escHtml(n.layerName) + '">› ' + escHtml(n.layerName) + '</span>'
            : '';
        var tagHtml = n.tag
            ? '<span class="lm-note-tag">#' + escHtml(n.tag) + '</span>'
            : '';

        return (
            '<article class="lm-note color-' + color + resolvedCls + '" ' +
                'data-id="' + escHtml(n.id) + '" ' +
                'data-comp="' + escHtml(n.compName || "") + '" ' +
                'data-layer="' + escHtml(n.layerName || "") + '" ' +
                'data-testid="lm-note-card">' +
                '<div class="lm-note-text">' + escHtml(n.text || "") + '</div>' +
                '<div class="lm-note-meta">' +
                    compHtml +
                    layerHtml +
                    tagHtml +
                    '<span class="lm-note-time">' + escHtml(timeAgo(n.createdAt)) + '</span>' +
                '</div>' +
                '<div class="lm-note-bottom">' +
                    '<span class="lm-note-hint">→ Navigate</span>' +
                    '<button class="lm-icon-btn is-resolve" data-action="resolve" ' +
                            'title="' + resolveTitle + '" data-testid="lm-note-resolve">' + resolveGlyph + '</button>' +
                    '<button class="lm-icon-btn is-delete" data-action="delete" ' +
                            'title="Delete note" data-testid="lm-note-delete">×</button>' +
                '</div>' +
            '</article>'
        );
    }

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
            if (e.key === "Enter") {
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
            LM_navigateTo(compName, layerName);
        });

        window.addEventListener("focus", function () { LM_getContext(); });
    }

    // ----------------------------------------------------------------------
    // Bootstrap
    // ----------------------------------------------------------------------
    function init() {
        cacheEls();
        attachListeners();
        try {
            csInterface.addEventListener(
                "com.adobe.csxs.events.ThemeColorChanged",
                function () { /* fixed dark list pane, no-op */ }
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
        navigateTo:  LM_navigateTo,
        filterNotes: LM_filterNotes,
        getContext:  LM_getContext,
        state:       LM_state
    };
})();
