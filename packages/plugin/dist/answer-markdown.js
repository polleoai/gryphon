"use strict";
/**
 * Reads the markdown of an answer into a plain tree. No Obsidian, no elements: answer-view.ts draws the tree, and
 * writes it back as text for exported notes.
 *
 * An answer can be steered by a web page or a note the assistant read, so the tree has no place for anything that loads
 * or runs: a picture and an embed are links, HTML is text, a code block's language is only a word.
 * Every step is linear in the text, or close to it; a very deep structure ends as text.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseAnswer = parseAnswer;
exports._namesIn = _namesIn;
exports.webAddress = webAddress;
exports.noteTarget = noteTarget;
exports.parseInline = parseInline;
exports.inlineText = inlineText;
const MAX_DEPTH = 16;
/** Marks (`**`, `~~`, …) inside each other. Thousands would end in "Maximum call stack size exceeded". */
const MAX_MARKS = 100;
/** A longer row of the same sign is a row of characters. Each two or three would be a mark inside the one before. */
const MAX_ROW = 6;
const MAX_URL = 2000;
/** Longer words of a link aren't searched for names of websites: the link always shows where it leads. */
const MAX_WORDS = 300;
function parseAnswer(text) {
    return _blocks(String(text ?? "").replace(/\r\n?/g, "\n").split("\n"), 0, { cells: 5000 });
}
// ── Addresses ──────────────────────────────────────────────────
/** Characters nobody sees, and those that turn the direction of writing: an address with one isn't what it looks like. */
const UNSEEN = /[\p{Cf}\p{Co}\u115f\u1160\u3164\uffa0\u2800]/u;
/** The same without the two joiners, which Persian, Indian scripts and many emoji need. Fine in names, not in addresses. */
const UNSEEN_IN_WORDS = /(?![\u200c\u200d])[\p{Cf}\p{Co}\u115f\u1160\u3164\uffa0\u2800]/u;
const _seen = (s) => s.replace(new RegExp(UNSEEN_IN_WORDS, "gu"), "");
const _blankWords = (s) => s.replace(/[\u200c\u200d\s]/g, "") === "";
/** A dot with a thin space beside it, and the Chinese full stop between Latin letters, which a browser takes for a dot. */
const THIN_DOT = /[\u2005-\u200a\u202f\u205f]*\.[\u2005-\u200a\u202f\u205f]*|(?<=[A-Za-z0-9-])[\u3002\uff61](?=[A-Za-z0-9-])/gu;
const FILE_NAME = /\.(?:html?|js|css|json|txt|pdf|csv|ya?ml|xml|png|jpe?g|gif|svg|docx?|xlsx?|pptx?|ipynb|toml|tsx|jsx|cpp|exe|dmg)$/i;
/**
 * Every name in the words that could be a computer's: four numbers, or parts with dots between them, the last one of two
 * signs or more. Part by part: one pattern for it would begin anew at each part, which takes the square of the length.
 */
function _namesIn(words) {
    const out = [];
    for (const run of (words.match(/[\p{L}\p{N}\p{M}.-]+/gu) ?? []).flatMap((r) => r.split(/\.{2,}/))) {
        const parts = run.split(".").filter(Boolean); // a dot can stand before it and behind it
        let last = parts.length - 1;
        while (last > 0 && [...parts[last]].length < 2)
            last--;
        for (let i = 0; i < parts.length - 1;) {
            const n = i + 3 < parts.length && parts.slice(i, i + 4).every((x) => /^\d{1,3}$/.test(x)) ? 4 : last > i ? last - i + 1 : 0;
            if (n)
                out.push(parts.slice(i, i + n).join("."));
            i += n || 1;
        }
    }
    return out;
}
/** The words of a link. Words that look like an address, but not the one behind them, get the real one added. */
function _linkText(kids, url) {
    const clean = (ks) => ks.map((k) => (k.t === "text" || k.t === "code" ? { ...k, text: _seen(k.text) } : "kids" in k ? { ...k, kids: clean(k.kids) } : k));
    const out = clean(kids), words = inlineText(out).trim();
    if (_blankWords(words))
        return [{ t: "text", text: url }];
    const real = /^mailto:/i.test(url) ? url.slice(7).split("?")[0] : new URL(url).host;
    const mail = /^mailto:/i.test(url), plain = (h) => h.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    const long = words.length > MAX_WORDS;
    // A file's name isn't a computer's, if no address can end that way.
    const named = (long ? [] : _namesIn(words.replace(new RegExp(UNSEEN, "gu"), "").replace(THIN_DOT, ".").normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, ""))).map(plain)
        .filter((n) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(n) || (/\p{L}/u.test(n.slice(n.lastIndexOf(".") + 1)) && !FILE_NAME.test(n)))
        .map((n) => { try {
        return plain(new URL(`https://${n}`).hostname);
    }
    catch {
        return n;
    } });
    const honest = words === url || (!long && named.every((n) => (mail ? words.toLowerCase() === real.toLowerCase() : n === plain(real.replace(/:\d+$/, "")))));
    return honest ? out : [...out, { t: "text", text: ` (${real})` }];
}
/** What Obsidian shows itself. A click on another kind of file hands it to the system, so its name is always shown. */
const SHOWN_FILES = /\.(?:md|canvas|base|pdf|png|jpe?g|gif|svg|webp|avif|bmp|mp3|wav|m4a|ogg|flac|3gp|webm|mp4|mov|mkv|ogv)$/i;
function _noteText(kids, target) {
    const file = target.split("#", 1)[0], other = /\.[^./\\\s]+\s*$/.test(file) && !/\.\d+\s*$/.test(file) && !SHOWN_FILES.test(file);
    const words = _seen(inlineText(kids)).trim();
    return _blankWords(words) ? [{ t: "text", text: target }] : other && !words.includes(file) ? [...kids, { t: "text", text: ` (${file})` }] : kids;
}
// eslint-disable-next-line no-control-regex -- a new line in the subject starts another field for some mail programs
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A mail address with one receiver, and nothing beside a subject and a text: no other receiver that the link doesn't show. */
function _oneReceiver(mailto) {
    try {
        if (mailto.includes("#"))
            return false; // where it ends the address differs between mail programs
        const u = new URL(mailto), to = decodeURIComponent(u.pathname);
        return /^[^\s,;@]+@[^\s,;@]+$/.test(to) && [...u.searchParams].every(([k, v]) => /^body$/i.test(k) || (/^subject$/i.test(k) && !CONTROL.test(v)));
    }
    catch {
        return false;
    }
}
/** A web or mail address as it may be clicked, or "" for everything else (obsidian:, file:, javascript:, …). */
function webAddress(raw) {
    const s = raw.trim();
    // eslint-disable-next-line no-control-regex -- a control character inside an address hides what it is
    if (!s || s.length > MAX_URL || /[\u0000-\u0020\u007f]/.test(s))
        return "";
    if (UNSEEN.test(s) || !/^(https?:\/\/[^/]|mailto:[^/])/i.test(s))
        return "";
    if (/^mailto:/i.test(s) && !_oneReceiver(s))
        return "";
    try {
        return ["http:", "https:", "mailto:"].includes(new URL(s).protocol) ? s : "";
    }
    catch {
        return "";
    }
}
/** The note a relative link names, or "" when it isn't one: another protocol, another computer (//host, \\host). */
function noteTarget(raw) {
    let s = raw.trim();
    try {
        s = decodeURIComponent(s);
    }
    catch { /* a stray % is part of the name */ }
    // eslint-disable-next-line no-control-regex -- see webAddress
    if (!s || s.length > 1000 || /[\u0000-\u001f\u007f]/.test(s))
        return "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || /^[/\\]{2}/.test(s) || /[\\[\]|<>`]/.test(s) || UNSEEN_IN_WORDS.test(s) || _blankWords(s))
        return "";
    return s;
}
// ── Blocks ─────────────────────────────────────────────────────
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HR = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?=[ \t]|$)/;
const QUOTE = /^ {0,3}>/;
const _blank = (l) => l.trim() === "";
function _indent(line) {
    let n = 0;
    for (const c of line) {
        if (c === " ")
            n++;
        else if (c === "\t")
            n += 4 - (n % 4);
        else
            break;
    }
    return n;
}
/** The line without its first `n` columns of white space. */
function _cut(line, n) {
    let i = 0, col = 0;
    while (i < line.length && col < n) {
        if (line[i] === " ")
            col++;
        else if (line[i] === "\t")
            col += 4 - (col % 4);
        else
            break;
        i++;
    }
    return " ".repeat(Math.max(0, col - n)) + line.slice(i);
}
function _fence(line) {
    const m = FENCE.exec(line);
    if (!m || (m[2][0] === "`" && m[3].includes("`")))
        return null;
    return { pad: m[1].length, mark: m[2], lang: m[3].trim().split(/\s/, 1)[0] || "" };
}
function _heading(line) {
    const m = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(line);
    if (!m)
        return null;
    let text = line.slice(m[0].length).trim();
    let end = text.length;
    while (end > 0 && text[end - 1] === "#")
        end--;
    if (end < text.length && (end === 0 || text[end - 1] === " " || text[end - 1] === "\t"))
        text = text.slice(0, end).trimEnd();
    return { level: m[1].length, text };
}
/** The cells of a table row; `\|` is a character of the cell. */
function _cells(line) {
    const cells = [];
    const s = line.trim();
    let cur = "";
    for (let i = s[0] === "|" ? 1 : 0; i < s.length; i++) {
        if (s[i] === "\\" && s[i + 1] === "|") {
            cur += "|";
            i++;
        }
        else if (s[i] === "\\" && i + 1 < s.length) {
            cur += s[i] + s[i + 1];
            i++;
        }
        else if (s[i] === "|") {
            cells.push(cur.trim());
            cur = "";
        }
        else
            cur += s[i];
    }
    if (cur.trim() || s[s.length - 1] !== "|")
        cells.push(cur.trim());
    return cells;
}
function _tableAlign(head, rule) {
    if (!head.includes("|") || !rule || !/^[ \t|:-]+$/.test(rule) || !rule.includes("-"))
        return null;
    const cols = _cells(rule);
    if (cols.length !== _cells(head).length || !cols.every((c) => /^:?-+:?$/.test(c)))
        return null;
    return cols.map((c) => (c[0] === ":" && c[c.length - 1] === ":" && c.length > 1 ? "center" : c[c.length - 1] === ":" ? "right" : c[0] === ":" ? "left" : ""));
}
/** Does this line begin something that ends a paragraph? */
function _starts(line, next) {
    if (_fence(line) || _heading(line) || HR.test(line) || QUOTE.test(line) || line.trimStart().startsWith("$$"))
        return true;
    const m = ITEM.exec(line);
    if (m && _indent(line) < 4 && line.length > m[0].length && (!/\d/.test(m[2]) || /^1[.)]$/.test(m[2])))
        return true;
    return _tableAlign(line, next) !== null;
}
/** `left.cells`: how many empty cells may still be added to short table rows, in the whole answer. */
function _blocks(lines, depth, left) {
    const out = [];
    if (depth > MAX_DEPTH) {
        const text = lines.join("\n").trim();
        return text ? [{ t: "p", kids: [{ t: "text", text }] }] : [];
    }
    let i = 0;
    let noMathEnd = false; // no line after this one closes a formula: looked for once, not once per "$$"
    while (i < lines.length) {
        const line = lines[i];
        if (_blank(line)) {
            i++;
            continue;
        }
        const f = _fence(line);
        if (f) {
            const body = [];
            i++;
            for (; i < lines.length; i++) {
                const c = _fence(lines[i]);
                if (c && c.mark[0] === f.mark[0] && c.mark.length >= f.mark.length && !c.lang) {
                    i++;
                    break;
                }
                body.push(_cut(lines[i], f.pad));
            }
            out.push({ t: "code", lang: f.lang, text: body.join("\n") });
            continue;
        }
        const trimmed = line.trim();
        if (trimmed.startsWith("$$") && _indent(line) < 4) {
            const same = trimmed.length > 4 && trimmed.endsWith("$$") ? trimmed.slice(2, -2) : "";
            if (same && !same.includes("$$")) {
                out.push({ t: "math", text: same.trim() });
                i++;
                continue;
            }
            if (!trimmed.slice(2).includes("$$") && !noMathEnd) {
                let j = i + 1;
                while (j < lines.length && !lines[j].includes("$$"))
                    j++;
                if (j >= lines.length)
                    noMathEnd = true;
                else if (lines[j].trim().endsWith("$$") && lines[j].indexOf("$$") === lines[j].lastIndexOf("$$")) {
                    const last = lines[j].trim().slice(0, -2);
                    out.push({ t: "math", text: [trimmed.slice(2), ...lines.slice(i + 1, j), last].join("\n").trim() });
                    i = j + 1;
                    continue;
                }
            }
        }
        const h = _heading(line);
        if (h) {
            out.push({ t: "h", level: h.level, kids: parseInline(h.text) });
            i++;
            continue;
        }
        if (HR.test(line)) {
            out.push({ t: "hr" });
            i++;
            continue;
        }
        if (QUOTE.test(line)) {
            const body = [];
            while (i < lines.length && !_blank(lines[i])) {
                if (QUOTE.test(lines[i]))
                    body.push(lines[i].replace(/^ {0,3}> ?/, ""));
                else if (body.length && !_blank(body[body.length - 1]) && !_starts(lines[i], lines[i + 1]))
                    body.push(lines[i]);
                else
                    break;
                i++;
            }
            const c = /^\[!([^\]\n]{1,60})\][+-]?(.*)$/.exec(body[0]);
            if (c) {
                const kind = c[1].split("|")[0].trim().toLowerCase();
                const title = c[2].trim() || kind.charAt(0).toUpperCase() + kind.slice(1);
                out.push({ t: "callout", kind: kind.replace(/[^a-z0-9-]/g, "-"), title: parseInline(title), kids: _blocks(body.slice(1), depth + 1, left) });
            }
            else
                out.push({ t: "quote", kids: _blocks(body, depth + 1, left) });
            continue;
        }
        const m = ITEM.exec(line);
        if (m && _indent(line) < 4) {
            i = _list(lines, i, depth, out, left);
            continue;
        }
        if (_indent(line) >= 4) {
            const body = [];
            while (i < lines.length && (_blank(lines[i]) || _indent(lines[i]) >= 4))
                body.push(_cut(lines[i++], 4));
            while (body.length && _blank(body[body.length - 1]))
                body.pop();
            out.push({ t: "code", lang: "", text: body.join("\n") });
            continue;
        }
        const align = _tableAlign(line, lines[i + 1]);
        if (align) {
            const rows = [];
            const head = _cells(line).map((c) => parseInline(c));
            i += 2;
            for (; i < lines.length && !_blank(lines[i]) && lines[i].includes("|") && !QUOTE.test(lines[i]) && !_fence(lines[i]); i++) {
                const cells = _cells(lines[i]);
                const want = Math.max(Math.min(cells.length, align.length), left.cells > 0 ? align.length : 0);
                left.cells -= want - Math.min(cells.length, align.length);
                rows.push(Array.from({ length: want }, (_x, k) => parseInline(cells[k] || "")));
                // More cells than columns: Obsidian drops them. Here nothing the assistant wrote disappears.
                if (cells.length > align.length && align.length)
                    rows[rows.length - 1][align.length - 1].push({ t: "text", text: " | " + cells.slice(align.length).join(" | ") });
            }
            out.push({ t: "table", align, head, rows });
            continue;
        }
        const para = [line.trim()];
        for (i++; i < lines.length && !_blank(lines[i]) && !_starts(lines[i], lines[i + 1]); i++)
            para.push(lines[i].trim());
        out.push({ t: "p", kids: parseInline(para.join("\n")) });
    }
    return out;
}
function _list(lines, from, depth, out, left) {
    const first = ITEM.exec(lines[from]);
    const kindOf = (mark) => (/\d/.test(mark) ? mark[mark.length - 1] : mark);
    const kind = kindOf(first[2]);
    const base = _indent(lines[from]);
    const list = { t: "list", ordered: /\d/.test(first[2]), start: parseInt(first[2], 10) || 0, items: [] };
    let i = from;
    while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        const ind = _indent(lines[i]);
        if (!m || kindOf(m[2]) !== kind || ind > base + 1 || ind < base || HR.test(lines[i]))
            break;
        const rest = lines[i].slice(m[0].length);
        const gap = _indent(rest);
        const content = ind + m[2].length + (gap >= 1 && gap <= 4 && !_blank(rest) ? gap : 1);
        const body = [_blank(rest) ? "" : _cut(rest, content - ind - m[2].length)];
        let tight = true, blank = false;
        for (i++; i < lines.length; i++) {
            const l = lines[i];
            if (_blank(l)) {
                blank = true;
                body.push("");
                continue;
            }
            const n = _indent(l);
            // Two columns are enough for what belongs to the item: assistants often don't count the marker's width.
            if (n >= Math.min(content, base + 2)) {
                if (blank)
                    tight = false;
                body.push(_cut(l, Math.min(n, content)));
                blank = false;
                continue;
            }
            if (blank || ITEM.test(l) || _starts(l, lines[i + 1]))
                break;
            body.push(l.trim()); // a paragraph goes on without indentation
        }
        while (body.length > 1 && body[body.length - 1] === "")
            body.pop();
        const task = /^\[([ xX])\][ \t]+/.exec(body[0]);
        if (task)
            body[0] = body[0].slice(task[0].length);
        list.items.push({ task: task ? (task[1] === " " ? "open" : "done") : "", kids: _blocks(body, depth + 1, left), tight });
    }
    out.push(list);
    return i;
}
// ── Inside a line ──────────────────────────────────────────────
const PUNCT = /[!-/:-@[-`{-~]/;
const ENTITY = { deg: "\u00b0", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab", raquo: "\u00bb", middot: "\u00b7", bull: "\u2022", para: "\u00b6", sect: "\u00a7", reg: "\u00ae", trade: "\u2122", euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2", plusmn: "\u00b1", frac12: "\u00bd", sup2: "\u00b2", sup3: "\u00b3", micro: "\u00b5", divide: "\u00f7", minus: "\u2212", ne: "\u2260", le: "\u2264", ge: "\u2265", infin: "\u221e", harr: "\u2194", uarr: "\u2191", darr: "\u2193", check: "\u2713",
    agrave: "\u00e0", aacute: "\u00e1", acirc: "\u00e2", auml: "\u00e4", ccedil: "\u00e7", egrave: "\u00e8", eacute: "\u00e9", ecirc: "\u00ea", euml: "\u00eb", iacute: "\u00ed", ntilde: "\u00f1", oacute: "\u00f3", ocirc: "\u00f4", ouml: "\u00f6", uacute: "\u00fa", uuml: "\u00fc", szlig: "\u00df", Auml: "\u00c4", Ouml: "\u00d6", Uuml: "\u00dc", Eacute: "\u00c9", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", times: "\u00d7", rarr: "\u2192", larr: "\u2190" };
function _entity(s, i) {
    const m = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,6}\d{0,2}));/.exec(s.slice(i, i + 12));
    if (!m)
        return null;
    if (m[3])
        return Object.hasOwn(ENTITY, m[3]) ? [ENTITY[m[3]], m[0].length] : null;
    const n = m[1] ? parseInt(m[1], 10) : parseInt(m[2], 16);
    return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) && !(n >= 0x7f && n < 0xa0) ? [String.fromCodePoint(n), m[0].length] : null;
}
/** For every run of backticks: where it is, and per length the later runs that can close it. */
function _tickRuns(s) {
    const runs = new Map();
    for (let i = 0; i < s.length; i++) {
        if (s[i] !== "`")
            continue;
        let n = 1;
        while (s[i + n] === "`")
            n++;
        const at = runs.get(n);
        if (at)
            at.push(i);
        else
            runs.set(n, [i]);
        i += n;
    }
    return runs;
}
/** Where the bracket that closes each "[" is. Escaped ones and those inside code don't count. */
function _brackets(s, codeEnd) {
    const pairs = new Map();
    const open = [];
    for (let i = 0; i < s.length; i++) {
        if (s[i] === "\\")
            i++;
        else if (s[i] === "`") {
            const e = codeEnd(i);
            if (e > 0)
                i = e - 1;
            else
                while (s[i + 1] === "`")
                    i++;
        }
        else if (s[i] === "[")
            open.push(i);
        else if (s[i] === "]" && open.length)
            pairs.set(open.pop(), i);
    }
    return pairs;
}
/** `(address "title")` at i: the address and where it ends. */
function _destination(s, i) {
    let k = i + 1;
    while (s[k] === " " || s[k] === "\n") {
        if (++k - i > 100)
            return null;
    }
    let url = "";
    const stop = Math.min(s.length, k + MAX_URL);
    if (s[k] === "<") {
        for (k++; k < stop && s[k] !== ">" && s[k] !== "\n"; k++) {
            if (s[k] === "\\" && PUNCT.test(s[k + 1] || ""))
                k++;
            url += s[k];
        }
        if (s[k] !== ">")
            return null;
        k++;
    }
    else {
        let open = 0;
        for (; k < stop && !/\s/.test(s[k]); k++) {
            if (s[k] === "\\" && PUNCT.test(s[k + 1] || ""))
                k++;
            else if (s[k] === "(") {
                if (++open > 32)
                    return null;
            }
            else if (s[k] === ")" && open-- === 0)
                break;
            else if (s[k] === "&") {
                const e = _entity(s, k);
                if (e) {
                    url += e[0];
                    k += e[1] - 1;
                    continue;
                }
            }
            url += s[k];
        }
    }
    // A title, or white space inside the address: up to the closing bracket on this line.
    if (s[k] !== ")") {
        const rest = s.slice(k, k + 500);
        const m = /^\s+(?:"[^"\n]*"|'[^'\n]*')?\s*\)/.exec(rest);
        if (m)
            return { url, end: k + m[0].length };
        const close = rest.search(/[)\n]/);
        if (close < 0 || rest[close] !== ")")
            return null;
        return { url: url + rest.slice(0, close), end: k + close + 1 };
    }
    return { url, end: k + 1 };
}
function parseInline(s, inLink = false) {
    const out = [];
    const open = [];
    const count = {};
    const runs = _tickRuns(s);
    const used = new Map();
    /** The end of the code span that opens at i, or 0. */
    const codeEnd = (i) => {
        let n = 1;
        while (s[i + n] === "`")
            n++;
        const at = runs.get(n);
        if (!at)
            return 0;
        let k = used.get(n) || 0;
        while (k < at.length && at[k] <= i)
            k++;
        used.set(n, k);
        return k < at.length ? at[k] + n : 0;
    };
    const pairs = _brackets(s, codeEnd);
    used.clear();
    let buf = "";
    const flush = () => { if (buf) {
        out.push({ t: "text", text: buf });
        buf = "";
    } };
    const push = (n) => { flush(); out.push(n); };
    let wikiEnd = -2; // where the next "]]" is: -2 not looked yet, -1 none
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === "\\") {
            if (s[i + 1] === "\n") {
                push({ t: "br" });
                i += 2;
                continue;
            }
            if (PUNCT.test(s[i + 1] || "")) {
                buf += s[i + 1];
                i += 2;
                continue;
            }
        }
        else if (c === "\n") {
            buf = buf.trimEnd();
            push({ t: "br" });
            i++;
            continue;
        }
        else if (c === "`") {
            const e = codeEnd(i);
            let n = 1;
            while (s[i + n] === "`")
                n++;
            if (e) {
                let code = s.slice(i + n, e - n).replace(/\n/g, " ");
                if (code.length > 2 && code[0] === " " && code[code.length - 1] === " " && code.trim())
                    code = code.slice(1, -1);
                push({ t: "code", text: code });
                i = e;
            }
            else {
                buf += s.slice(i, i + n);
                i += n;
            }
            continue;
        }
        else if (c === "$") {
            const n = s[i + 1] === "$" ? 2 : 1;
            const mark = "$".repeat(n);
            let e = s.indexOf(mark, i + n);
            if (e > 0 && s[e - 1] === "\\" && n === 1)
                e = -1; // an escaped sign: no formula here
            const body = e > 0 ? s.slice(i + n, Math.min(e, i + 3000)) : "";
            if (e > 0 && e - i < 3000 && body.trim() && (n === 2 || (!/^\s|\s$|\n/.test(body) && !/\d/.test(s[e + 1] || "")))) {
                push({ t: "math", text: body.trim(), display: n === 2 });
                i = e + n;
            }
            else {
                buf += mark;
                i += n;
            }
            continue;
        }
        else if (c === "&") {
            const e = _entity(s, i);
            if (e) {
                buf += e[0];
                i += e[1];
                continue;
            }
        }
        else if (c === "<") {
            const br = /^<br\s{0,3}\/?>/i.exec(s.slice(i, i + 10));
            if (br) {
                push({ t: "br" });
                i += br[0].length;
                continue;
            }
            const auto = /^<((?:https?:\/\/|mailto:)[^<>\s]*)>/i.exec(s.slice(i, i + 8).match(/^<(https?:\/\/|mailto:)/i) ? s.slice(i, i + MAX_URL) : "");
            const url = auto && webAddress(auto[1]);
            if (url && !inLink) {
                push({ t: "link", href: url, kids: [{ t: "text", text: url }] });
                i += auto[0].length;
                continue;
            }
        }
        else if (c === "h" && !inLink && (s.startsWith("https://", i) || s.startsWith("http://", i)) && !/\w/.test(s[i - 1] || "")) {
            let e = i + 7;
            const stop = Math.min(s.length, i + MAX_URL);
            let round = 0;
            while (e < stop && !/[\s<>"'`|*\]]/.test(s[e])) {
                if (s[e] === "(")
                    round++;
                else if (s[e] === ")" && round-- <= 0)
                    break;
                e++;
            }
            while (e > i + 7 && /[.,;:!?_~=]/.test(s[e - 1]))
                e--;
            const url = webAddress(s.slice(i, e));
            if (url) {
                push({ t: "link", href: url, kids: [{ t: "text", text: url }] });
                i = e;
                continue;
            }
        }
        else if (c === "[" || (c === "!" && s[i + 1] === "[")) {
            const pic = c === "!";
            const b = pic ? i + 1 : i;
            if (s[b + 1] === "[" && !inLink) {
                if (wikiEnd !== -1 && wikiEnd < b + 2)
                    wikiEnd = s.indexOf("]]", b + 2);
                const e = wikiEnd;
                if (e >= 0 && e - b < 1000) {
                    const inner = s.slice(b + 2, e);
                    const bar = inner.indexOf("|");
                    const target = noteTarget(bar < 0 ? inner : inner.slice(0, bar).replace(/\\$/, ""));
                    if (target && !/[[\]\n]/.test(inner)) {
                        // For a picture the part after "|" is its width.
                        const label = bar < 0 || pic ? target : inner.slice(bar + 1).trim() || target;
                        push({ t: "note", target, kids: _noteText([{ t: "text", text: label }], target) });
                        i = e + 2;
                        continue;
                    }
                }
            }
            const close = pairs.get(b);
            const d = close !== undefined && s[close + 1] === "(" ? _destination(s, close + 1) : null;
            if (d && close !== undefined) {
                const label = s.slice(b + 1, close);
                const kids = pic || inLink ? [{ t: "text", text: label.length < 2000 ? _plain(label) : label }] : parseInline(label, true);
                const url = webAddress(d.url), note = url ? "" : noteTarget(d.url);
                const shown = _hasText(kids) ? kids : [{ t: "text", text: d.url }];
                flush();
                if (inLink)
                    out.push(...shown);
                else if (url)
                    out.push({ t: "link", href: url, kids: _linkText(shown, url) });
                else if (note)
                    out.push({ t: "note", target: note, kids: _noteText(shown, note) });
                // Not an address Gryphon opens: the words, and what was behind them.
                else
                    out.push(...kids, { t: "text", text: ` (${_seen(d.url)})` });
                i = d.end;
                continue;
            }
            if (pic) {
                buf += "![";
                i += 2;
                continue;
            }
        }
        else if (c === "*" || c === "_" || c === "~" || c === "=") {
            let n = 1;
            while (s[i + n] === c)
                n++;
            const before = i ? s[i - 1] : " ", after = s[i + n] || " ";
            if (n > MAX_ROW || ((c === "~" || c === "=") && n !== 2)) {
                buf += c.repeat(n);
                i += n;
                continue;
            }
            const bs = /\s/.test(before), as = /\s/.test(after), bp = /[\p{P}\p{S}]/u.test(before), ap = /[\p{P}\p{S}]/u.test(after);
            const left = !as && (!ap || bs || bp), right = !bs && (!bp || as || ap);
            const canOpen = c === "_" ? left && (!right || bp) : !as;
            const canClose = c === "_" ? right && (!left || ap) : !bs;
            flush();
            let rest = n;
            if (canClose) {
                while (rest > 0 && (count[c] || 0) > 0) {
                    let o = open[open.length - 1];
                    while (o.mark.ch !== c) {
                        open.pop();
                        count[o.mark.ch]--;
                        o = open[open.length - 1];
                    }
                    const two = c === "~" || c === "=" || (o.mark.n >= 2 && rest >= 2);
                    const kids = out.splice(o.at + 1);
                    if (!kids.length)
                        break;
                    out.push({ t: c === "~" ? "del" : c === "=" ? "mark" : two ? "strong" : "em", kids });
                    const take = two ? 2 : 1;
                    o.mark.n -= take;
                    rest -= take;
                    if (o.mark.n <= 0) {
                        open.pop();
                        count[c]--;
                    }
                }
            }
            if (rest > 0) {
                const mark = { t: "delim", ch: c, n: rest };
                out.push(mark);
                if (canOpen) {
                    open.push({ at: out.length - 1, mark });
                    count[c] = (count[c] || 0) + 1;
                    if (open.length > MAX_MARKS)
                        count[open.shift().mark.ch]--; // stays a character
                }
            }
            i += n;
            continue;
        }
        buf += c;
        i++;
    }
    buf = buf.trimEnd();
    flush();
    return _settle(out);
}
/** Marks that found no partner are characters again; neighbouring texts become one. */
function _settle(toks) {
    const out = [];
    for (const k of toks) {
        let n;
        if (k.t === "delim") {
            if (k.n <= 0)
                continue;
            n = { t: "text", text: k.ch.repeat(k.n) };
        }
        else
            n = "kids" in k ? { ...k, kids: _settle(k.kids) } : k;
        const last = out[out.length - 1];
        if (n.t === "text" && last?.t === "text")
            out[out.length - 1] = { t: "text", text: last.text + n.text };
        else
            out.push(n);
    }
    return out;
}
/** The words of a picture's description or of a link inside a link. */
function _plain(label) {
    return inlineText(parseInline(label.replace(/!?\[/g, "\\[").replace(/\]\(/g, "]\\("), true));
}
function inlineText(kids) {
    return kids.map((k) => (k.t === "br" ? " " : "kids" in k ? inlineText(k.kids) : k.text)).join("");
}
const _hasText = (kids) => inlineText(kids).trim() !== "";
