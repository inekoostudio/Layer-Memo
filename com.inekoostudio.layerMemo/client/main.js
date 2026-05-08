/* ==========================================================================
   LayerMemo — main.js
   Inekoo Studio
   --------------------------------------------------------------------------
   Panel logic. Bridges CEP front-end ↔ ExtendScript host.
   --------------------------------------------------------------------------
   Resilience model:
     • Notes are tracked by stable AE IDs (compId + layerId) when available
       (AE 22.0+). Name fields are kept as fallback for older AE / legacy
       notes and are auto-healed on every reconcile pass.
     • Notes that can no longer be resolved are flagged `orphaned: true` and
       surfaced in the UI with a warning badge instead of silently breaking.
     • Layers that carry at least one note get a discreet timeline marker
       ("📝 LayerMemo") — user-toggleable via the ⚙ settings popover.
   ========================================================================== */

(function () {
    "use strict";

    var csInterface = new CSInterface();

    var LM_state = {
        notes: [],
        filter: "",
        context: {
            projectName: null, projectPath: null,
            compName: null, layerName: null, labelIndex: 0,
            compId: 0, layerId: 0
        },
        // Last project path we loaded notes for. Used to detect project
        // switches between window-focus events so the panel reloads the
        // correct project's notes automatically.
        loadedProjectKey: null,
        composerColorOverride: null,
        composerChecklist: false,
        settings: { markersEnabled: true }
    };

    // ----------------------------------------------------------------------
    // Color system
    // ----------------------------------------------------------------------
    var LABEL_COLORS = {
        1: "red",       2: "yellow",    3: "aqua",     4: "pink",
        5: "lavender",  6: "peach",     7: "seafoam",  8: "blue",
        9: "green",    10: "purple",   11: "orange",  12: "brown",
       13: "fuchsia",  14: "cyan",     15: "sandstone", 16: "darkgreen"
    };
    var TAG_COLORS = { todo: "yellow", client: "blue", bug: "pink", done: "green" };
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
        for (var i = 0; i < tag.length; i++) h = ((h << 5) - h + tag.charCodeAt(i)) | 0;
        return COLOR_POOL[Math.abs(h) % COLOR_POOL.length];
    }
    function resolveNoteColor(note) {
        if (!note) return "yellow";
        if (note.color) return note.color;
        if (note.labelIndex && LABEL_COLORS[note.labelIndex]) return LABEL_COLORS[note.labelIndex];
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
        els.projectName   = document.getElementById("lm-project-name");
        els.projectHint   = document.getElementById("lm-project-hint");
        els.ctxComp       = document.getElementById("lm-ctx-comp");
        els.ctxLayer      = document.getElementById("lm-ctx-layer");
        els.composer      = document.getElementById("lm-composer");
        els.input         = document.getElementById("lm-note-input");
        els.tagInput      = document.getElementById("lm-tag-input");
        els.tagSuggest    = document.getElementById("lm-tag-suggestions");
        els.saveBtn       = document.getElementById("lm-save-btn");
        els.refreshBtn    = document.getElementById("lm-refresh-ctx");
        els.settingsBtn   = document.getElementById("lm-settings-btn");
        els.settingsMenu  = document.getElementById("lm-settings-menu");
        els.settingsMarkers = document.getElementById("lm-setting-markers");
        els.legacyImport  = document.getElementById("lm-legacy-import-btn");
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
        }, 2200);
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

    // Count active (non-resolved-independent) notes for a given layer
    function notesOnLayer(compId, compName, layerId, layerName) {
        var count = 0;
        for (var i = 0; i < LM_state.notes.length; i++) {
            var n = LM_state.notes[i];
            if (!n || n.orphaned) continue;
            var compMatches = (compId && n.compId === compId) ||
                              (compName && n.compName === compName);
            var layerMatches = (layerId && n.layerId === layerId) ||
                               (layerName && n.layerName === layerName);
            if (compMatches && layerMatches) count++;
        }
        return count;
    }

    // ----------------------------------------------------------------------
    // Public-ish API
    // ----------------------------------------------------------------------
    // Build a stable per-project key. Prefer the .aep file path; fall back
    // to the project's display name (used while the project is unsaved).
    function projectKeyFor(ctx) {
        if (!ctx) return "";
        if (ctx.projectPath) return "path:" + ctx.projectPath;
        if (ctx.projectName) return "name:" + ctx.projectName;
        return "unknown";
    }

    function LM_getContext(cb) {
        evalJSX("LM_getContext()", function (raw) {
            var ctx = tryParseJSON(raw, {});
            var prevKey = LM_state.loadedProjectKey;
            LM_state.context = {
                projectName: ctx.projectName || null,
                projectPath: ctx.projectPath || null,
                compName:   ctx.compName  || null,
                layerName:  ctx.layerName || null,
                labelIndex: typeof ctx.labelIndex === "number" ? ctx.labelIndex : 0,
                compId:     typeof ctx.compId     === "number" ? ctx.compId     : 0,
                layerId:    typeof ctx.layerId    === "number" ? ctx.layerId    : 0
            };
            renderContext();
            renderComposer();
            renderNotes();   // is-current highlight may change

            // Detect project switch — reload notes for the now-active .aep
            // and notify the user. This is the core of the per-project fix.
            var nowKey = projectKeyFor(LM_state.context);
            if (prevKey !== null && prevKey !== nowKey) {
                LM_state.loadedProjectKey = nowKey;
                LM_loadNotes();
                refreshLegacyImportVisibility();
                toast(
                    "Switched to " + (LM_state.context.projectName || "project"),
                    "ok"
                );
            } else if (prevKey === null) {
                LM_state.loadedProjectKey = nowKey;
            }

            if (typeof cb === "function") cb(LM_state.context);
        });
    }

    function LM_getSettings(cb) {
        evalJSX("LM_getSettings()", function (raw) {
            var s = tryParseJSON(raw, { markersEnabled: true });
            LM_state.settings.markersEnabled = (s.markersEnabled !== false);
            if (els.settingsMarkers) {
                els.settingsMarkers.checked = LM_state.settings.markersEnabled;
            }
            if (typeof cb === "function") cb(LM_state.settings);
        });
    }

    // Load notes, then ask AE to reconcile them (heal names, detect orphans).
    function LM_loadNotes(cb) {
        evalJSX("LM_reconcile()", function (raw) {
            var payload = tryParseJSON(raw, null);
            var notes, healed = 0, orphans = 0;
            if (payload && Array.isArray(payload.notes)) {
                notes   = payload.notes;
                healed  = payload.healed  || 0;
                orphans = payload.orphans || 0;
            } else {
                // Fallback to plain load if reconcile failed
                evalJSX("LM_getNotes()", function (raw2) {
                    var arr = tryParseJSON(raw2, []);
                    LM_state.notes = Array.isArray(arr) ? arr : [];
                    refreshTagSuggestions();
                    renderNotes();
                    renderFooter();
                    if (typeof cb === "function") cb(LM_state.notes);
                });
                return;
            }
            LM_state.notes = notes;
            refreshTagSuggestions();
            renderNotes();
            renderFooter();
            if (healed > 0) {
                toast(healed + " note" + (healed === 1 ? "" : "s") + " healed (renamed)", "ok");
            }
            if (typeof cb === "function") cb(LM_state.notes);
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
        var ctx = LM_state.context;

        var note = {
            id:         "lm_" + Date.now() + "_" + Math.floor(Math.random() * 1e6),
            compName:   ctx.compName  || null,
            layerName:  ctx.layerName || null,
            compId:     ctx.compId    || 0,          // stable AE ID (22+)
            layerId:    ctx.layerId   || 0,
            labelIndex: ctx.labelIndex || 0,
            text:       rawText,
            tag:        tag,
            color:      LM_state.composerColorOverride || null,
            type:       LM_state.composerChecklist ? "checklist" : "text",
            items:      null,
            createdAt:  Math.floor(Date.now() / 1000),
            resolved:   false,
            orphaned:   false
        };
        if (note.type === "checklist") {
            note.items = rawText.split(/\r?\n/)
                .map(function (l) { return l.trim(); })
                .filter(function (l) { return l.length > 0; })
                .map(function (l) { return { text: l, done: false }; });
            if (!note.items.length) { toast("Add at least one line", "error"); return; }
        }

        els.saveBtn.disabled = true;
        evalJSX("LM_saveNote(" + jsxStr(JSON.stringify(note)) + ")", function (raw) {
            els.saveBtn.disabled = false;
            if (raw !== "ok") {
                toast("Save failed: " + (raw || "unknown"), "error");
                return;
            }
            // Add timeline marker (if enabled and a layer is actually attached)
            if (LM_state.settings.markersEnabled && note.layerName) {
                markLayer(note.compId, note.layerId, note.compName, note.layerName);
            }
            els.input.value = "";
            els.tagInput.value = "";
            LM_state.composerColorOverride = null;
            LM_state.composerChecklist = false;
            renderComposer();
            toast(note.type === "checklist" ? "Checklist saved" : "Note saved", "ok");
            LM_loadNotes();
        });
    }

    function LM_deleteNote(id) {
        if (!id) return;
        var n = findNote(id);
        evalJSX("LM_deleteNote(" + jsxStr(id) + ")", function (raw) {
            if (raw !== "ok") { toast("Delete failed", "error"); return; }
            toast("Deleted", "ok");
            // Optimistically drop from state so "notes on this layer" count is correct
            LM_state.notes = LM_state.notes.filter(function (x) { return x.id !== id; });
            if (n && n.layerName) {
                var remaining = notesOnLayer(n.compId, n.compName, n.layerId, n.layerName);
                if (remaining === 0) {
                    unmarkLayer(n.compId, n.layerId, n.compName, n.layerName);
                }
            }
            LM_loadNotes();
        });
    }

    function LM_resolveNote(id) {
        if (!id) return;
        evalJSX("LM_resolveNote(" + jsxStr(id) + ")", function (raw) {
            if (raw === "ok") LM_loadNotes();
            else toast("Update failed", "error");
        });
    }

    function LM_navigateTo(note) {
        if (!note || !note.compName && !note.compId) return;
        if (note.orphaned) {
            toast("This note's target is no longer in the project", "error");
            return;
        }
        var script = "LM_navigateTo(" +
            jsxStr(note.compName || "") + ", " +
            jsxStr(note.layerName || "") + ", " +
            jsxStr(note.compId || 0) + ", " +
            jsxStr(note.layerId || 0) +
        ")";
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

    function LM_updateNote(note, opts) {
        if (!note || !note.id) return;
        for (var i = 0; i < LM_state.notes.length; i++) {
            if (LM_state.notes[i].id === note.id) { LM_state.notes[i] = note; break; }
        }
        renderNotes();
        renderFooter();
        evalJSX("LM_updateNote(" + jsxStr(JSON.stringify(note)) + ")", function (raw) {
            if (raw !== "ok") {
                toast("Update failed", "error");
                LM_loadNotes();
            }
        });
    }

    // Thin wrappers for marker calls (fire-and-forget)
    function markLayer(compId, layerId, compName, layerName) {
        var script = "LM_markLayer(" +
            jsxStr(compId || 0) + ", " + jsxStr(layerId || 0) + ", " +
            jsxStr(compName || "") + ", " + jsxStr(layerName || "") + ")";
        evalJSX(script);
    }
    function unmarkLayer(compId, layerId, compName, layerName) {
        var script = "LM_unmarkLayer(" +
            jsxStr(compId || 0) + ", " + jsxStr(layerId || 0) + ", " +
            jsxStr(compName || "") + ", " + jsxStr(layerName || "") + ")";
        evalJSX(script);
    }

    // Markers toggle: sync every layer that currently has ≥1 note
    function setMarkersEnabled(on) {
        LM_state.settings.markersEnabled = !!on;
        evalJSX("LM_setMarkersEnabled(" + (on ? "true" : "false") + ")", function () {
            if (on) {
                // Re-apply markers to every unique noted layer
                var seen = {};
                for (var i = 0; i < LM_state.notes.length; i++) {
                    var n = LM_state.notes[i];
                    if (!n || n.orphaned || !n.layerName) continue;
                    var key = (n.compId || n.compName) + "::" + (n.layerId || n.layerName);
                    if (seen[key]) continue;
                    seen[key] = 1;
                    markLayer(n.compId, n.layerId, n.compName, n.layerName);
                }
                toast("Markers enabled", "ok");
            } else {
                // Remove all LayerMemo markers
                var seenOff = {};
                for (var j = 0; j < LM_state.notes.length; j++) {
                    var m = LM_state.notes[j];
                    if (!m || !m.layerName) continue;
                    var k = (m.compId || m.compName) + "::" + (m.layerId || m.layerName);
                    if (seenOff[k]) continue;
                    seenOff[k] = 1;
                    unmarkLayer(m.compId, m.layerId, m.compName, m.layerName);
                }
                toast("Markers removed", "ok");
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
        for (var k = 0; k < all.length; k++) html += '<option value="' + escHtml(all[k]) + '"></option>';
        els.tagSuggest.innerHTML = html;
    }

    // ----------------------------------------------------------------------
    // Rendering
    // ----------------------------------------------------------------------
    function renderContext() {
        var ctx = LM_state.context;

        // Project identity (which .aep are these notes attached to?)
        if (els.projectName) {
            var pn = ctx.projectName || "Untitled Project";
            els.projectName.textContent = pn;
            els.projectName.title = ctx.projectPath || pn;
        }
        if (els.projectHint) {
            // No saved file path → project hasn't been saved to disk yet
            els.projectHint.hidden = !!ctx.projectPath;
        }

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

    function activeComposerColor() {
        if (LM_state.composerColorOverride) return LM_state.composerColorOverride;
        var idx = LM_state.context.labelIndex;
        if (idx && LABEL_COLORS[idx]) return LABEL_COLORS[idx];
        return "yellow";
    }

    function renderComposer() {
        var color = activeComposerColor();
        els.composer.className = "lm-composer color-" + color + (isDark(color) ? " text-light" : "");
        var swatches = els.composer.querySelectorAll(".lm-swatch");
        for (var i = 0; i < swatches.length; i++) {
            var c = swatches[i].getAttribute("data-color");
            var match = (LM_state.composerColorOverride === null && c === "")
                     || (LM_state.composerColorOverride && c === LM_state.composerColorOverride);
            swatches[i].classList.toggle("is-selected", !!match);
        }
        els.checklistBtn.setAttribute("aria-pressed", LM_state.composerChecklist ? "true" : "false");
        els.checklistBtn.textContent = (LM_state.composerChecklist ? "☑" : "☐") + " Checklist";
        els.input.placeholder = LM_state.composerChecklist
            ? "One item per line..."
            : "Take a note for this layer...";
    }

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
        return inItems ||
            (note.text     && note.text.toLowerCase().indexOf(q) !== -1) ||
            (note.compName && note.compName.toLowerCase().indexOf(q) !== -1) ||
            (note.layerName&& note.layerName.toLowerCase().indexOf(q) !== -1) ||
            (note.tag      && ("#" + note.tag).toLowerCase().indexOf(q) !== -1);
    }

    function isCurrentSelection(note) {
        var c = LM_state.context;
        if (!c.compName && !c.compId) return false;
        var sameComp = (c.compId && note.compId && c.compId === note.compId) ||
                       (c.compName && note.compName && c.compName === note.compName);
        if (!sameComp) return false;
        if (!note.layerName && !note.layerId) return !c.layerName && !c.layerId;
        return (c.layerId && note.layerId && c.layerId === note.layerId) ||
               (c.layerName && note.layerName && c.layerName === note.layerName);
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

    var COLOR_PICKER_SWATCHES = [
        "yellow", "blue", "pink", "green", "purple",
        "orange", "cyan", "lavender", "peach", "seafoam",
        "red", "fuchsia", "sandstone", "darkgreen", "brown",
        "gray", "charcoal"
    ];

    function renderNoteCard(n) {
        var color = resolveNoteColor(n);
        var darkText = isDark(color);
        var classes = "lm-note color-" + color +
                      (darkText ? " text-light" : "") +
                      (n.resolved ? " is-resolved" : "") +
                      (n.orphaned ? " is-orphan" : "") +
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
        var orphanHtml = n.orphaned
            ? '<span class="lm-orphan-badge" title="Layer or comp no longer in project" ' +
                    'data-testid="lm-note-orphan">⚠ orphan</span>'
            : '';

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
                'data-testid="lm-note-card">' +
                bodyHtml +
                '<div class="lm-note-meta">' +
                    compHtml + layerHtml + tagHtml + orphanHtml +
                    '<span class="lm-note-time">' + escHtml(timeAgo(n.createdAt)) + '</span>' +
                '</div>' +
                pickerHtml +
                '<div class="lm-note-bottom">' +
                    '<span class="lm-note-hint">' +
                        (n.orphaned ? '' : '→ Navigate') + '</span>' +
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

    function renderFooter() {
        var total = LM_state.notes.length;
        var resolved = 0, orphans = 0;
        for (var i = 0; i < total; i++) {
            if (LM_state.notes[i].resolved) resolved++;
            if (LM_state.notes[i].orphaned) orphans++;
        }
        var open = total - resolved;
        var parts = [];
        if (total === 0) { els.footerText.textContent = "0 notes"; return; }
        parts.push(total + (total === 1 ? " note" : " notes"));
        parts.push(open + " open");
        parts.push(resolved + " resolved");
        if (orphans > 0) parts.push(orphans + " orphan" + (orphans === 1 ? "" : "s"));
        els.footerText.textContent = parts.join(" · ");
    }

    // ----------------------------------------------------------------------
    // Legacy global notes — opt-in import (no auto-migration to avoid
    // attributing global notes to the wrong .aep).
    // ----------------------------------------------------------------------
    function refreshLegacyImportVisibility() {
        if (!els.legacyImport) return;
        evalJSX("LM_hasLegacyNotes()", function (raw) {
            var info = tryParseJSON(raw, { has: false, count: 0 });
            if (info && info.has && info.count > 0) {
                els.legacyImport.hidden = false;
                els.legacyImport.textContent =
                    "Import legacy global notes (" + info.count + ")…";
            } else {
                els.legacyImport.hidden = true;
            }
        });
    }

    function importLegacyNotes() {
        if (!els.legacyImport) return;
        els.legacyImport.disabled = true;
        evalJSX("LM_importLegacyNotes(true)", function (raw) {
            var res = tryParseJSON(raw, { imported: 0 });
            var n = (res && res.imported) || 0;
            if (n > 0) {
                // Wipe legacy store so the button hides and notes can't be
                // re-imported into a different project later by mistake.
                evalJSX("LM_clearLegacyNotes()", function () {
                    refreshLegacyImportVisibility();
                });
                toast(
                    "Imported " + n + " legacy note" + (n === 1 ? "" : "s") +
                    " into this project",
                    "ok"
                );
                LM_loadNotes();
            } else {
                toast("No legacy notes to import", "error");
                refreshLegacyImportVisibility();
            }
            els.legacyImport.disabled = false;
            els.settingsMenu.classList.remove("is-open");
        });
    }

    // ----------------------------------------------------------------------
    // Event wiring
    // ----------------------------------------------------------------------
    function findNote(id) {
        for (var i = 0; i < LM_state.notes.length; i++) {
            if (LM_state.notes[i].id === id) return LM_state.notes[i];
        }
        return null;
    }

    function attachListeners() {
        els.saveBtn.addEventListener("click", LM_saveNote);
        els.input.addEventListener("keydown", function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); LM_saveNote(); }
        });
        els.tagInput.addEventListener("keydown", function (e) {
            if (e.key === "Enter") { e.preventDefault(); LM_saveNote(); }
        });

        els.refreshBtn.addEventListener("click", function () {
            LM_getContext(function () { LM_loadNotes(); });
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
            LM_state.composerColorOverride = c ? c : null;
            renderComposer();
        });

        els.search.addEventListener("input", function (e) { LM_filterNotes(e.target.value); });

        // Settings popover
        els.settingsBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            els.settingsMenu.classList.toggle("is-open");
        });
        els.settingsMarkers.addEventListener("change", function (e) {
            setMarkersEnabled(e.target.checked);
        });
        if (els.legacyImport) {
            els.legacyImport.addEventListener("click", function (e) {
                e.stopPropagation();
                importLegacyNotes();
            });
        }

        // Notes list delegated clicks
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
                    LM_updateNote(n2);
                    return;
                }
            }
            LM_navigateTo(note);
        });

        // Click outside closes open pickers / settings
        document.addEventListener("click", function (e) {
            if (!e.target.closest || !e.target.closest(".lm-note")) {
                var open = els.list.querySelectorAll(".lm-note.is-picking");
                for (var i = 0; i < open.length; i++) open[i].classList.remove("is-picking");
            }
            if (!e.target.closest || (!e.target.closest("#lm-settings-menu") && !e.target.closest("#lm-settings-btn"))) {
                els.settingsMenu.classList.remove("is-open");
            }
        });

        window.addEventListener("focus", function () {
            LM_getContext(function () { LM_loadNotes(); });
        });
    }

    // ----------------------------------------------------------------------
    // Bootstrap
    // ----------------------------------------------------------------------
    function init() {
        cacheEls();
        attachListeners();
        renderComposer();
        try {
            csInterface.addEventListener(
                "com.adobe.csxs.events.ThemeColorChanged",
                function () { /* fixed dark list pane */ }
            );
        } catch (e) {}
        LM_getSettings();
        LM_getContext(function () {
            LM_loadNotes();
            refreshLegacyImportVisibility();
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }

    window.LayerMemo = {
        loadNotes:   LM_loadNotes,
        saveNote:    LM_saveNote,
        deleteNote:  LM_deleteNote,
        resolveNote: LM_resolveNote,
        updateNote:  LM_updateNote,
        navigateTo:  LM_navigateTo,
        filterNotes: LM_filterNotes,
        getContext:  LM_getContext,
        getSettings: LM_getSettings,
        setMarkersEnabled: setMarkersEnabled,
        importLegacyNotes: importLegacyNotes,
        refreshLegacyImportVisibility: refreshLegacyImportVisibility,
        state:       LM_state
    };
})();
