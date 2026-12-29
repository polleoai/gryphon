"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.drawAnswer = drawAnswer;
exports.texIsPlain = texIsPlain;
exports.mathElementIsPlain = mathElementIsPlain;
exports.answerToNote = answerToNote;
/**
 * Draws an answer in the chat, and writes it as text for exported notes.
 *
 * Obsidian's own renderer isn't used for text from the assistant. It puts the answer into the page as HTML, so a picture
 * or a frame asks its server for it at once, and then every other plugin's code runs on it (a `dataviewjs` block, inline
 * `$=`). A page or note that steers the assistant could send data out that way without a question to the user.
 * Here every element is made by name from the short list below, with the answer only ever as text in it.
 */
const obsidian_1 = require("obsidian");
const answer_markdown_1 = require("./answer-markdown");
const tex_commands_1 = require("./tex-commands");
const MAX_TEXT = 400_000;
const MAX_TEX = 2000;
const MAX_FORMULAS = 300;
const MAX_COLOURED = 10_000;
function drawAnswer(text, el) {
    if (typeof text !== "string")
        return;
    if (text.length > MAX_TEXT) {
        el.createEl("pre", { text });
        return;
    }
    const later = { formulas: [], code: [] };
    _drawBlocks((0, answer_markdown_1.parseAnswer)(text), el, later);
    if (later.formulas.length)
        void _drawFormulas(later.formulas);
    if (later.code.length)
        void _colour(later.code);
}
function _drawBlocks(blocks, el, later, tight = false) {
    for (const b of blocks) {
        switch (b.t) {
            case "p":
                _drawInline(b.kids, tight ? el : el.createEl("p"), later);
                break;
            case "h":
                _drawInline(b.kids, el.createEl(`h${b.level}`), later);
                break;
            case "hr":
                el.createEl("hr");
                break;
            case "math":
                _formula(b.text, true, el.createEl("p"), later);
                break;
            case "quote":
                _drawBlocks(b.kids, el.createEl("blockquote"), later);
                break;
            case "callout": {
                const box = el.createDiv({ cls: "callout", attr: { "data-callout": b.kind } });
                _drawInline(b.title, box.createDiv({ cls: "callout-title" }).createDiv({ cls: "callout-title-inner" }), later);
                if (b.kids.length)
                    _drawBlocks(b.kids, box.createDiv({ cls: "callout-content" }), later);
                break;
            }
            case "code": {
                const pre = el.createEl("pre");
                const code = pre.createEl("code", { text: b.text });
                if (b.lang && b.text.length <= MAX_COLOURED)
                    later.code.push({ el: code, lang: b.lang, text: b.text });
                const button = pre.createEl("button", { cls: "gryphon-copy-code", text: "Copy", attr: { type: "button", "aria-label": "Copy code" } });
                button.addEventListener("click", () => { navigator.clipboard.writeText(b.text).catch(() => { }); });
                break;
            }
            case "list": {
                const list = b.ordered ? el.createEl("ol", { attr: { start: String(b.start) } }) : el.createEl("ul");
                for (const item of b.items) {
                    const li = list.createEl("li", { cls: item.task ? `task-list-item${item.task === "done" ? " is-checked" : ""}` : "" });
                    if (item.task)
                        li.createEl("input", { attr: { type: "checkbox", disabled: "true", ...(item.task === "done" ? { checked: "true" } : {}) } });
                    _drawBlocks(item.kids, li, later, item.tight);
                }
                break;
            }
            case "table": {
                const table = el.createEl("table");
                const row = (at, tag, cells) => {
                    const tr = at.createEl("tr");
                    cells.forEach((c, i) => _drawInline(c, tr.createEl(tag, b.align[i] ? { attr: { align: b.align[i] } } : {}), later));
                };
                row(table.createEl("thead"), "th", b.head);
                if (b.rows.length) {
                    const body = table.createEl("tbody");
                    for (const r of b.rows)
                        row(body, "td", r);
                }
                break;
            }
        }
    }
}
function _drawInline(kids, el, later) {
    for (const k of kids) {
        switch (k.t) {
            case "text":
                el.appendText(k.text);
                break;
            case "br":
                el.createEl("br");
                break;
            case "code":
                el.createEl("code", { text: k.text });
                break;
            case "math":
                _formula(k.text, k.display, el, later);
                break;
            case "link":
                _drawInline(k.kids, el.createEl("a", { cls: "external-link", attr: {
                        href: k.href, target: "_blank", rel: "noopener nofollow", "aria-label": k.href, "data-tooltip-position": "top",
                    } }), later);
                break;
            case "note":
                // The chat's own click handler opens it.
                _drawInline(k.kids, el.createEl("a", { cls: "internal-link", attr: { href: "#", "data-href": k.target, "aria-label": k.target, "data-tooltip-position": "top" } }), later);
                break;
            default: _drawInline(k.kids, el.createEl(k.t), later);
        }
    }
}
// ── Formulas ───────────────────────────────────────────────────
/** Only commands and environments from the list, so nothing in it can open, load, style or define anything. */
function texIsPlain(tex) {
    if (tex.length > MAX_TEX)
        return false;
    tex = tex.replace(/\\\\/g, " "); // a line break, which may stand right before a letter
    for (const m of tex.matchAll(/\\([a-zA-Z]+)/g))
        if (!tex_commands_1.TEX_COMMANDS.has(m[1]))
            return false;
    if (/\\[bx]?cancel\s*\[/.test(tex))
        return false; // colours, white on white included
    const named = [...tex.matchAll(/\\(?:begin|end)(?![a-zA-Z])/g)].length;
    const known = [...tex.matchAll(/\\(?:begin|end)\{([a-zA-Z]+\*?)\}/g)].filter((m) => tex_commands_1.TEX_ENVIRONMENTS.has(m[1])).length;
    return named === known;
}
/** The second look, at what MathJax made: its own elements, with attributes that load nothing. */
function mathElementIsPlain(el) {
    if (!/^(mjx-[a-z0-9-]+|span)$/i.test(el.tagName))
        return false;
    for (const { name, value } of Array.from(el.attributes)) {
        if (!/^(class|style|jax|display|width|align|justify|size|space|variant|tabindex|role|limits|aria-[a-z]+|data-[a-z-]+|ctxtmenu_counter|texclass|notation|dtable|side|breakable|overflow|type|atop|delims|noic|inline-breaks|lineno|data-[a-z-]+)$/i.test(name))
            return false;
        if (/url|image|src|import|expression|\\|\/\/|@/i.test(value) && name !== "class" && !/^(aria|data)-/i.test(name))
            return false;
    }
    return Array.from(el.children).every(mathElementIsPlain);
}
function _formula(tex, display, el, later) {
    const span = el.createSpan({ cls: display ? "gryphon-math gryphon-math-block" : "gryphon-math", text: tex });
    if (later.formulas.length < MAX_FORMULAS && texIsPlain(tex))
        later.formulas.push({ el: span, tex, display });
}
async function _drawFormulas(formulas) {
    try {
        await (0, obsidian_1.loadMathJax)();
        for (const f of formulas) {
            let made;
            try {
                made = (0, obsidian_1.renderMath)(f.tex, f.display);
            }
            catch {
                continue;
            } // stays as written
            if (made.attributes && !mathElementIsPlain(made))
                continue;
            f.el.empty();
            f.el.appendChild(made);
        }
        await (0, obsidian_1.finishRenderMath)();
    }
    catch { /* no MathJax: the formulas stay as written */ }
}
async function _colour(code) {
    try {
        const prism = (await (0, obsidian_1.loadPrism)());
        if (!prism)
            return;
        for (const c of code) {
            const lang = c.lang.toLowerCase();
            const grammar = Object.hasOwn(prism.languages, lang) ? prism.languages[lang] : null;
            if (!grammar || typeof grammar !== "object")
                continue;
            const tokens = prism.tokenize(c.text, grammar);
            if (_tokenText(tokens) !== c.text)
                continue;
            c.el.empty();
            c.el.addClass("gryphon-coloured");
            _drawTokens(tokens, c.el);
        }
    }
    catch { /* no colours */ }
}
function _tokenText(t) {
    return typeof t === "string" ? t : Array.isArray(t) ? t.map(_tokenText).join("") : _tokenText(t.content);
}
function _drawTokens(t, el) {
    if (typeof t === "string")
        el.appendText(t);
    else if (Array.isArray(t))
        for (const k of t)
            _drawTokens(k, el);
    else
        _drawTokens(t.content, el.createSpan({ cls: /^[a-z-]+$/.test(t.type) ? `token ${t.type}` : "token" }));
}
// ── Exported notes ─────────────────────────────────────────────
/** Languages of programs and data. Every other word after ``` may be a block another plugin (or Obsidian) runs. */
const NOTE_LANGUAGES = new Set(("bash sh zsh shell powershell bat c cpp csharp cs css diff dockerfile go graphql html http ini java javascript js json json5 jsonc jsx kotlin latex tex less lua makefile " +
    "markdown md matlab nginx objectivec perl php plaintext python py r ruby rb rust rs sass scss scala sql swift text toml ts tsx typescript txt vb xml yaml yml").split(" "));
/**
 * The answer as markdown that loads and runs nothing when Obsidian draws the note, with other plugins' code reading it.
 *
 * What counts is the drawn note. Dataview looks there for "key:: value", in code as well, when every escape is gone, and
 * draws the value again as markdown. So no two colons touch in a note, however they would get together, and no line of
 * code begins with "=", which is a query. And nothing is safe only because it's code: Obsidian doesn't see each block and
 * each piece of code that Gryphon sees.
 */
function answerToNote(text, quoted = false) {
    if (typeof text !== "string")
        return "";
    text = text.replace(/\0/g, "\ufffd"); // a browser drops it, and what it kept apart would touch
    const plain = () => (quoted ? _codeAsText(text) : _fenced("text", text));
    let out = text.length > MAX_TEXT ? plain() : _blocksToNote((0, answer_markdown_1.parseAnswer)(text), quoted).join("\n\n");
    if (quoted)
        out = _quoted(out);
    // With one of these line ends in it a [[link]] is none for Obsidian. Here at the end: an entity or a %E2%80%A8 is one, too.
    out = out.replace(/[\u2028\u2029]/g, " ").replace(COLONS, "$&\u200b");
    // Templater reads a new note's raw text, code included, and later the drawn text, where an escaped sign is a sign again.
    return out.replace(/(<|&lt;)(?=\\?%)/g, "$1\u200b");
}
/** A colon, however it is written, that another one follows, with nothing between them that would still be there in the drawn note. */
const COLONS = /(?::|&(?:colon|#0*58|#x0*3a)\b;?)(?=\\*(?:%%|:|&(?:colon|#0*58|#x0*3a)\b))/gi;
/**
 * Code with nothing in it that loads or runs should Obsidian lose the block: its editor does so behind some lists. An
 * invisible sign goes before "=" at the start of a line, behind four blanks (code by its indentation) or a backtick, into a picture's or an embed's "![", behind
 * the "<" of a tag or of Templater, however it is written, before the language of another block, into "$$" and into TeX commands that aren't on the list.
 */
function _inert(text) {
    // Two "$" may be a formula: only the commands from the list work in it.
    const formula = text.indexOf("$") !== text.lastIndexOf("$");
    if (formula)
        text = text.replace(/\\(?=([a-zA-Z]+))/g, (c, name) => (tex_commands_1.TEX_COMMANDS.has(name) ? c : `${c}\u200b`));
    return text
        .replace(/(^|\n)((?:[^\S\n]|[\u200b>])*)(?=\$?=)/g, "$1$2\u200b")
        .replace(/(?<![^\S\n])[^\S\n]+(?=\$?=)/g, (blanks) => (blanks.length > 3 || blanks.includes("\t") ? `${blanks}\u200b` : blanks))
        .replace(/`(?=[^\S\n]*\$?=)/g, "`\u200b")
        .replace(/!(?=\\*\[)/g, "!\u200b")
        .replace(/<(?=[a-zA-Z/!?])/g, "<\u200b")
        .replace(/(?:<|&(?:lt|#0*60|#x0*3c);?)(?=\\?&(?:percnt|#0*37|#x0*25)\b)|&(?:lt|#0*60|#x0*3c);?(?=\\?%)/gi, "$&\u200b")
        .replace(/(`{3}|~{3})(?=[^`~\n])/g, "$1\u200b")
        .replace(/\$(?=\$)/g, "$\u200b");
}
function _fenced(lang, text) {
    text = _inert(text);
    let longest = 2;
    for (const m of text.matchAll(/`{3,}/g))
        longest = Math.max(longest, m[0].length);
    const fence = "`".repeat(longest + 1);
    return `${fence}${lang}\n${text}\n${fence}`;
}
const _indentBy = (s, pad) => s.split("\n").map((l, i) => (i && l ? pad + l : l)).join("\n");
/**
 * Code inside a quote or a list. Obsidian doesn't see each block of code there that Gryphon sees, or ends it at another
 * line, and what follows would be markdown again. So it's written as lines of text with every sign escaped.
 */
const _codeAsText = (text) => text.split("\n").map((l) => {
    const pad = /^[ \t]*/.exec(l)[0].replace(/\t/g, "    ").length;
    return "&nbsp;".repeat(Math.min(pad, 40)) + _lineStarts(_escape(l.trimStart(), false));
}).join("\n");
function _blocksToNote(blocks, quoted = false) {
    const parts = [];
    for (const b of blocks) {
        switch (b.t) {
            case "p":
                parts.push(_lineStarts(_inlineToNote(b.kids)));
                break;
            case "h":
                parts.push(`${"#".repeat(b.level)} ${_inlineToNote(b.kids).replace(/\n/g, " ")}`);
                break;
            case "hr":
                parts.push("---");
                break;
            case "math":
                parts.push(quoted ? _codeAsText(b.text) : _fenced("text", b.text));
                break;
            case "code":
                parts.push(quoted ? _codeAsText(b.text) : _fenced(NOTE_LANGUAGES.has(b.lang.toLowerCase()) ? b.lang : "text", b.text));
                break;
            case "quote":
                parts.push(_quoted(_blocksToNote(b.kids, true).join("\n\n")));
                break;
            case "callout":
                parts.push(_quoted(`[!${b.kind}] ${_inlineToNote(b.title).replace(/\n/g, " ")}\n${_blocksToNote(b.kids, true).join("\n\n")}`.trimEnd()));
                break;
            case "list":
                parts.push(b.items.map((item, i) => {
                    const mark = b.ordered ? `${b.start + i}. ` : "- ";
                    const task = item.task ? (item.task === "done" ? "[x] " : "[ ] ") : "";
                    return mark + task + _indentBy(_blocksToNote(item.kids, true).join(_close(item) ? "\n" : "\n\n"), " ".repeat(mark.length));
                }).join("\n"));
                break;
            case "table": {
                const row = (cells) => `| ${cells.join(" | ")} |`;
                const cell = (c) => _inlineToNote(c, true).replace(/\n/g, "<br>");
                parts.push([row(b.head.map(cell)), row(b.align.map((a) => (a === "center" ? ":-:" : a === "right" ? "--:" : a === "left" ? ":--" : "---"))), ...b.rows.map((r) => row(r.map(cell)))].join("\n"));
                break;
            }
        }
    }
    return parts;
}
/** May the parts of an item stand line by line? Only a text and a list that can begin right below one. */
const _close = (item) => item.tight && item.kids.every((k) => k.t === "p" || (k.t === "list" && (!k.ordered || k.start === 1)));
const _quoted = (s) => s.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
/** A line of text that would start a heading, list, quote, rule or table there. */
const _lineStarts = (s) => s.replace(/^([ \t]*)([#>+-]|(?:\d{1,9})(?=[.)](?:\s|$)))/gm, (_m, a, b) => (/\d/.test(b) ? `${a}${b}\\` : `${a}\\${b}`));
function _escape(s, table) {
    // "<" as an entity: older versions of Obsidian read "\\<!--" as a comment all the same. "!" at the end: a link may follow,
    // and the two together would be a picture.
    const t = s.replace(/[\\`*[\]$~=^_]|%(?=%)|!$/g, "\\$&").replace(/&(?=[#a-zA-Z]|$)/g, "&amp;").replace(/</g, "&lt;").replace(/https?:/gi, (m) => m.slice(0, -1) + "\\:");
    return table ? t.replace(/\|/g, "\\|") : t;
}
/** Pieces side by side, kept apart where their signs would make one longer sign (a fence out of two "~~"). */
const _join = (parts) => parts.map((b, i) => (i && /[`~=*_]/.test(b[0]) && parts[i - 1].endsWith(b[0]) ? `\u200b${b}` : b)).join("");
/** Code whose signs could end a mark or a link, or be something if they got free: each sign as an entity. */
const _codeAsEntities = (s) => `<code>${s.replace(/<(?=%)/g, "<\u200b").replace(/[&<>[\]`*_~=$%^\\!|]|:(?=\/\/)/g, (c) => `&#${c.charCodeAt(0)};`)}</code>`;
/** What stands in a note as text, though it's more than that in the chat; else null. */
function _onlyText(k) {
    // As it was written. Obsidian's own MathJax would draw it in a note: it makes "::" of ": :" and lets a formula define commands.
    if (k.t === "math") {
        const mark = k.display ? "$$" : "$";
        return mark + k.text + mark;
    }
    // Should Obsidian see no link there, its name would be markdown: a formula, a comment.
    if (k.t === "note" && /\$|%%/.test(k.target)) {
        const words = (0, answer_markdown_1.inlineText)(k.kids);
        return words.includes(k.target) ? words : `${words} (${k.target})`;
    }
    // http://[::1]: neither the colons nor the brackets can be written otherwise, so no link.
    if (k.t === "link" && /^[a-z]+:\/\/[^/?#]*\[/i.test(k.href))
        return `${(0, answer_markdown_1.inlineText)(k.kids)} (${k.href})`;
    return null;
}
/** Without empty texts and what holds only those; neighbouring texts are one, so that they are escaped as one. */
function _merged(kids) {
    const out = [];
    for (const k of kids) {
        const text = _onlyText(k), last = out[out.length - 1];
        const n = text !== null ? { t: "text", text } : "kids" in k ? { ...k, kids: _merged(k.kids) } : k;
        if (n.t === "text" && last?.t === "text")
            out[out.length - 1] = { t: "text", text: last.text + n.text };
        else if (n.t === "text" ? n.text : n.t === "link" || n.t === "note" || !("kids" in n) || n.kids.length)
            out.push(n);
    }
    return out;
}
/** An empty line would end the paragraph, in the middle of a link: it gets an invisible sign. */
function _inlineToNote(kids, table = false) {
    const all = _merged(kids);
    return _mergedToNote(all, table, all.some((k) => "kids" in k)).replace(/\n(?=[^\S\n]*\n)/g, "\n\u200b");
}
/** `marks`: there is a mark or a link in this line. */
function _mergedToNote(kids, table, marks) {
    return _join(kids.map((k) => {
        switch (k.t) {
            case "text": return _escape(k.text, table);
            case "br": return "\n";
            case "code": {
                // Inline queries of other plugins start with a sign; the invisible space in front makes them code again.
                const text = /^\s*[\w./@"'([{-]/.test(k.text) && !/^\s*[A-Z_]+\[/.test(k.text) ? k.text : `\u200b${k.text}`;
                // Obsidian doesn't always see code where Gryphon does. It ends a mark at the first sign for it, in code as well, and
                // not always where Gryphon ends it. With a mark or a link in the line no backtick stands there that could pair up otherwise.
                if (marks || /[&<[`$]|%%/.test(text))
                    return _codeAsEntities(text);
                return `\`${table ? text.replace(/\|/g, "\\|") : text}\``;
            }
            case "math": return _escape(k.text, table); // never here: _merged made it text
            case "link": return `[${_mergedToNote(k.kids, table, marks)}](${k.href.replace(/(?<=:):/g, "%3A").replace(/%(?![0-9a-f]{2})/gi, "%25").replace(/&(?=#?\w+;)/g, "&amp;").replace(/[()[\]\\<>|*_`$\s]/g, (c) => encodeURIComponent(c) === c ? "%" + c.charCodeAt(0).toString(16) : encodeURIComponent(c))})`;
            case "note": return `[[${k.target.replace(/:(?=:)/g, ": ")}${table ? "\\|" : "|"}${(0, answer_markdown_1.inlineText)(k.kids).replace(/[\\|[\]<>`!$=%\n]/g, " ").trim() || k.target}]]`;
            case "strong": return `**${_mergedToNote(k.kids, table, marks)}**`;
            case "em": return `*${_mergedToNote(k.kids, table, marks)}*`;
            case "del": return _join(["~~", _mergedToNote(k.kids, table, marks), "~~"]);
            default: return _join(["==", _mergedToNote(k.kids, table, marks), "=="]);
        }
    }));
}
