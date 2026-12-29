/**
 * How answers are drawn (2.14.5). An answer is text from outside: a web page or a note can steer it. Obsidian's own
 * renderer loads pictures and frames at once and runs other plugins' code on the text, so Gryphon draws answers itself.
 * Here: whatever the text, only elements and attributes from a fixed list are made, and nothing in them loads anything.
 */
const test = require("node:test");
const assert = require("node:assert");
const Module = require("module");
const stubPath = require.resolve("./_stubs/obsidian.js");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "obsidian") return stubPath;
  return originalResolve.call(this, request, ...args);
};
const obsidian = require("obsidian");
const { drawAnswer, answerToNote, texIsPlain, mathElementIsPlain } = require("../src/answer-view");
const { parseAnswer, _namesIn } = require("../src/answer-markdown");

// ── a small element: only what drawAnswer may use; anything else throws ──
const TAGS = new Set("p h1 h2 h3 h4 h5 h6 ul ol li input blockquote div span pre code button table thead tbody tr th td strong em del mark br hr a".split(" "));
const ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "data-href", "target", "rel", "aria-label", "data-tooltip-position"]),
  input: new Set(["type", "disabled", "checked"]), ol: new Set(["start"]), th: new Set(["align"]), td: new Set(["align"]),
  div: new Set(["data-callout"]), button: new Set(["type", "aria-label"]),
};
function node(tag = "div"): any {
  const n: any = { tag, cls: "", attr: {}, kids: [] as any[], on: {} as any };
  n.createEl = (t: string, o: any = {}) => {
    assert.ok(TAGS.has(t), `element <${t}> isn't on the list`);
    for (const k of Object.keys(o)) assert.ok(["cls", "text", "attr"].includes(k), `option ${k}`);
    const c = node(t); c.cls = o.cls || "";
    for (const [k, v] of Object.entries(o.attr || {})) {
      assert.ok(ATTRS[t]?.has(k), `attribute ${k} on <${t}> isn't on the list`);
      c.attr[k] = v;
    }
    if (o.text !== undefined) c.kids.push(String(o.text));
    n.kids.push(c); return c;
  };
  n.addClass = (c: string) => { n.cls = `${n.cls} ${c}`.trim(); };
  n.createDiv = (o: any) => n.createEl("div", typeof o === "string" ? { cls: o } : o);
  n.createSpan = (o: any) => n.createEl("span", typeof o === "string" ? { cls: o } : o);
  n.appendText = (t: string) => { assert.equal(typeof t, "string"); n.kids.push(t); };
  n.addEventListener = (e: string, f: any) => { n.on[e] = f; };
  n.empty = () => { n.kids.length = 0; };
  n.appendChild = (c: any) => { n.kids.push(c); return c; };
  return n;
}
const walk = (n: any, f: (x: any) => void) => { if (typeof n === "string") return; f(n); n.kids.forEach((k: any) => walk(k, f)); };
const textOf = (n: any): string => (typeof n === "string" ? n : n.tag === "br" ? "\n" : n.kids.map(textOf).join(""));
const all = (n: any, tag: string) => { const r: any[] = []; walk(n, (x) => { if (x.tag === tag) r.push(x); }); return r; };
function draw(text: string) {
  const root = node();
  drawAnswer(text, root);
  walk(root, (x) => {
    if (x.tag === "a" && x.attr.href !== undefined && !x.cls.includes("internal-link")) assert.match(x.attr.href, /^(https?:\/\/|mailto:)/i);
    if (x.tag === "input") assert.equal(x.attr.type, "checkbox");
    assert.doesNotMatch(x.cls, /language-|block-language|internal-embed/, "a class other plugins look for");
  });
  return root;
}
const shape = (n: any): any => (typeof n === "string" ? n : [n.tag, ...n.kids.map(shape)]);
const shapes = (t: string) => draw(t).kids.map(shape);

test("Obsidian's renderer is used nowhere in the plugin", () => {
  const fs = require("fs"), path = require("path"), dir = path.join(__dirname, "../src");
  for (const f of fs.readdirSync(dir)) {
    const code = fs.readFileSync(path.join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /MarkdownRenderer|MarkdownPreviewRenderer|innerHTML|outerHTML|insertAdjacentHTML|sanitizeHTMLToDom|DOMParser|createContextualFragment/, f);
  }
});

test("pictures, frames and other HTML load nothing: a picture is a link, HTML is shown as text", () => {
  const url = "http://127.0.0.1:9/p.png?d=made-up";
  let r = draw(`![chart](${url})`);
  assert.equal(all(r, "a").length, 1);
  assert.equal(all(r, "a")[0].attr.href, url);
  assert.match(textOf(r), /chart/);
  for (const html of [`<img src="${url}">`, `<iframe src="${url}"></iframe>`, `<video autoplay src='${url}'>`, `<svg><image href="${url}"/></svg>`,
    `<div style="background:url(${url})">x</div>`, `<style>@import "${url}"</style>`, `<link rel=stylesheet href=${url}>`, `<object data="${url}">`, `<!-- hidden -->`]) {
    r = draw(html);
    assert.equal(textOf(r), html, "every character is shown");
  }
  r = draw(`![${"a"}](obsidian://x?y=1)`);
  assert.equal(all(r, "a").length, 0);
  assert.match(textOf(r), /obsidian:\/\/x/);
});

test("an embed is a link to the note and loads nothing", () => {
  const a = all(draw("see ![[Folder/Pic.png|200]] and ![[Note#Part]]"), "a");
  assert.deepEqual(a.map((x: any) => [x.cls, x.attr["data-href"]]), [["internal-link", "Folder/Pic.png"], ["internal-link", "Note#Part"]]);
});

test("blocks and inline code for other plugins are plain code", () => {
  const r = draw("```dataviewjs\nfetch('x')\n```\n\n~~~query\ntag:#a\n~~~\n\n```mermaid\ngraph TD\n```\n\n`$= dv.x` and `= this.file`");
  assert.deepEqual(all(r, "code").map(textOf), ["fetch('x')", "tag:#a", "graph TD", "$= dv.x", "= this.file"]);
});

test("links: only web and mail addresses can be clicked, and the address shows", () => {
  const a = all(draw("[ok](https://example.com/a?b=1) [mail](mailto:a@example.com) https://example.org/x. <https://example.net>"), "a");
  assert.deepEqual(a.map((x: any) => x.attr.href), ["https://example.com/a?b=1", "mailto:a@example.com", "https://example.org/x", "https://example.net"]);
  assert.equal(a[0].attr["aria-label"], "https://example.com/a?b=1");
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "obsidian://open?vault=x", "file:///etc/hosts", "data:text/html,x", "app://local/x", "vscode://x", "//127.0.0.1/x", "\\\\\\\\host\\\\share", "java\tscript:x", "&#106;avascript:x", "<javascript:alert(1)>"]) {
    const r = draw(`[label](${bad})`);
    assert.equal(all(r, "a").length, 0, bad);
    assert.match(textOf(r), /label/, bad);
  }
  const n = all(draw("[[A b#c|shown]] [note](My%20Note.md)"), "a");
  assert.deepEqual(n.map((x: any) => [x.attr["data-href"], textOf(x)]), [["A b#c", "shown"], ["My Note.md", "note"]]);
});

test("a link says where it leads", () => {
  const shown = (t: string) => textOf(draw(t));
  assert.equal(shown("[https://bank.example](https://other.example/x)"), "https://bank.example (other.example)");
  assert.equal(shown("[**bank.example**/login](https://other.example)"), "bank.example/login (other.example)");
  assert.equal(shown("[mail me@bank.example](mailto:you@other.example)"), "mail me@bank.example (you@other.example)");
  for (const t of ["[https://a.example/x](https://a.example/x)", "[a.example](https://www.a.example/y)", "[the docs](https://a.example)", "[index.html](https://a.example/b/index.html)", "[version 2.14.4](https://a.example)", "[me@a.example](mailto:me@a.example)"]) assert.doesNotMatch(shown(t), / \(/, t);
  for (const [t, end] of [["[bank.com](https://other.example/bank.com)", "(other.example)"], ["[see\u2022bank.example](https://other.example)", "(other.example)"], ["[other.example or bank.example](https://other.example)", "(other.example)"], ["[a.example you@b.example](mailto:you@b.example)", "(you@b.example)"]]) assert.ok(shown(t).endsWith(end), t);
  for (const [t, end] of [['["bank.example"](https://other.example)', "(other.example)"], ["[10.0.0.1](https://other.example)", "(other.example)"], ["[.bank.example](https://other.example)", "(other.example)"], ["[\u2026bank.example](https://other.example)", "(other.example)"], ["[bank\u200d.example](https://other.example)", "(other.example)"], ["[bank.\u200cexample](https://other.example)", "(other.example)"], ["[ba\u200cnk.example](https://other.example)", "(other.example)"]]) assert.ok(shown(t).endsWith(end), t);
  assert.equal(all(draw("[a](mailto:a@b.example?subject=x&body=one%0D%0Atwo)"), "a").length, 1, "a text may have lines");
  for (const t of ["bank\u200a.example", "bank.\u2009example", "bank\u3002example", "bank\uff61example"]) assert.ok(shown(`[${t}](https://other.example)`).endsWith("(other.example)"), JSON.stringify(t));
  assert.equal(shown("[\u4f60\u597d\u3002\u4e16\u754c](https://a.example)"), "\u4f60\u597d\u3002\u4e16\u754c", "a full stop between Chinese words is one");
  // Signs nobody sees beside the dot, and marks that belong to the letter before them.
  for (const sign of ["\ufe0f", "\u034f", "\u180b", "\u{e0100}"]) for (const t of [`bank${sign}.example`, `bank.${sign}example`, `ba${sign}nk.example`]) assert.ok(shown(`[${t}](https://other.example)`).endsWith("(other.example)"), JSON.stringify(t));
  assert.ok(shown("[ba\u0323\u0331nk.example](https://other.example)").endsWith("(other.example)")); assert.ok(shown("[bank.exa\u0323\u0331mple](https://other.example)").endsWith("(other.example)"));
  assert.equal(shown("[m\u00fcnchen.example](https://m\u00fcnchen.example)"), "m\u00fcnchen.example"); assert.equal(shown("[[Release 2.14.5|notes]]"), "notes");
  for (const t of ["[support@bank.example](mailto:?to=x@other.example)", "[a](mailto:a@b.example?bcc=x@other.example)", "[a](mailto:a@b.example?b%63c=x@other.example)", "[a](mailto:a@b.example,x@other.example)", "[a](mailto:a@b.example%2Cx@other.example)", "[a](mailto:a@b.example?subject=x#&bcc=x@other.example)", "[a](mailto:a@b.example#x)", "[a](mailto:a@b.example?subject=x%0D%0ABcc:x@other.example)", "[a](mailto:a@b.example?subject=x%0ACc:x@other.example)", "[a](mailto:a@b.example?Subject=x%0D%0ABcc:x@other.example)", "[a](mailto:a@b.example?SUBJECT=x%0ACc:x@other.example)"]) assert.equal(all(draw(t), "a").length, 0, t);
  // Persian needs its joiner, and so do many emoji.
  for (const name of ["\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", "\ud83d\udc69\u200d\ud83d\udcbb Dev"]) { const a = all(draw(`[[${name}]] [${name}](https://a.example)`), "a"); assert.equal(a[0].attr["data-href"], name); assert.deepEqual(a.map(textOf), [name, name]); }
  assert.equal(shown("[\u200d](https://a.example)"), "https://a.example"); assert.equal(all(draw("[x](https://a\u200d.example)"), "a").length, 0);
  for (const t of ["[[setup.search-ms|Summary]]", "[[run.\u30d5|Summary]]", "[[run.command |Summary]]", "[[a.bat|Summary]]"]) assert.match(shown(t), /^Summary \(/, t);
  assert.equal(shown("[\u200b](https://a.example)"), "https://a.example", "no invisible link");
  for (const t of ["[x](https://a.example/\u202egnp.exe)", "[[a\u202eb]]", "[x](https://a\u200b.example)"]) assert.equal(all(draw(t), "a").length, 0, t);
  assert.doesNotMatch(shown("[a\u202eb](https://a.example)"), /\u202e/);
  assert.equal(shown("[[run.command|Summary]]"), "Summary (run.command)"); assert.equal(shown("[[Plan.md|Summary]] [[v1.2 notes|n]]"), "Summary n");
});

test("emphasis beside Chinese and Japanese punctuation, and quotes", () => {
  for (const [t, bold] of [["**重要：**请注意", "重要："], ["これは**太字（強調）**です", "太字（強調）"], ['**"quoted"**text', '"quoted"']]) assert.equal(textOf(all(draw(t), "strong")[0]), bold, t);
  assert.equal(all(draw("a * b * c, 5 ** 2 ** 1"), "em").length, 0);
});

test("a small text can't make a huge table", () => {
  let n = 0; walk(draw("|" + "a|".repeat(1000) + "\n|" + "-|".repeat(1000) + "\n" + "|\n".repeat(8000)), () => { n++; });
  assert.ok(n < 40_000, String(n));
  // Many tables, one per quote: the limit is the answer's, not the table's.
  n = 0; walk(draw(("> |" + "a|".repeat(200) + "\n> |" + "-|".repeat(200) + "\n" + "> |\n".repeat(50) + "\n").repeat(50)), () => { n++; });
  assert.ok(n < 60_000, String(n));
});

test("what answers usually hold is drawn as before", () => {
  assert.deepEqual(shapes("# T\n\none **two** *three* ~~four~~ ==five== `six`\nseven"),
    [["h1", "T"], ["p", "one ", ["strong", "two"], " ", ["em", "three"], " ", ["del", "four"], " ", ["mark", "five"], " ", ["code", "six"], ["br"], "seven"]]);
  assert.deepEqual(shapes("- a\n- b\n  - c\n\n1. x\n2. y\n   more"),
    [["ul", ["li", "a"], ["li", "b", ["ul", ["li", "c"]]]], ["ol", ["li", "x"], ["li", "y", ["br"], "more"]]]);
  assert.deepEqual(shapes("| a | b |\n|:-:|---|\n| `x\\|y` | <br> |"),
    [["table", ["thead", ["tr", ["th", "a"], ["th", "b"]]], ["tbody", ["tr", ["td", ["code", "x|y"]], ["td", ["br"]]]]]]);
  assert.deepEqual(shapes("> q\n> - i\n\n---\nend"), [["blockquote", ["p", "q"], ["ul", ["li", "i"]]], ["hr"], ["p", "end"]]);
  assert.deepEqual(shapes("***both*** snake_case_name 2*3*4 \\*no\\*"), [["p", ["em", ["strong", "both"]], " snake_case_name 2", ["em", "3"], "4 *no*"]]);
  assert.equal(all(draw("- [ ] a\n- [x] b"), "input").map((x: any) => "checked" in x.attr).join(), "false,true");
  assert.equal(all(draw("3. a\n4. b"), "ol")[0].attr.start, "3");
  const c = draw("> [!warning] Careful\n> text");
  assert.equal(c.kids[0].attr["data-callout"], "warning");
  assert.match(textOf(c), /Careful[\s\S]*text/);
  assert.equal(textOf(draw("costs $5 and $6, a &lt; b")), "costs $5 and $6, a < b");
  assert.equal(textOf(all(draw("```js\nlet a = 1;\n\nb()\n```"), "code")[0]), "let a = 1;\n\nb()");
  assert.equal(textOf(all(draw("- a\n\n  ```\n  x\n    y\n  ```"), "code")[0]), "x\n  y");
});

test("code has a button that copies exactly the code", async () => {
  const r = draw("```sh\nls -la\n```");
  let got = ""; const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (t: string) => { got = t; } } } });
  try { await all(r, "button")[0].on.click(); } finally { if (real) Object.defineProperty(globalThis, "navigator", real); else delete (globalThis as any).navigator; }
  assert.equal(got, "ls -la");
});

test("math: only known commands go to MathJax, the rest is shown as written", () => {
  for (const ok of ["x^2", "\\frac{a}{b}", "\\sum_{i=1}^n \\alpha_i", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "\\text{if } x \\le 3", "\\{ x \\}"]) assert.ok(texIsPlain(ok), ok);
  for (const ok of ["\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}", "a\\\\b"]) assert.ok(texIsPlain(ok), ok);
  for (const bad of ["a\\\\\\href{x}{y}", "\\cancel[mathcolor=white]{x}", "\\href{http://x}{y}", "\\style{background:url(http://x)}{y}", "\\class{a}{b}", "\\cssId{a}{b}", "\\unicode{65}", "\\mmlToken{mglyph}[src=x]{}", "\\require{html}", "\\def\\a{b}",
    "\\let\\a\\href", "\\newcommand{\\a}{b}", "\\csname href\\endcsname", "\\begin{html}x\\end{html}", "\\color{red}{x}", "\\text{\\href{x}{y}}", "\\begin {html}", "\\begin{\\alpha}", "x".repeat(3000)]) assert.ok(!texIsPlain(bad), bad.slice(0, 40));
  const seen: string[] = [];
  const saved = [obsidian.loadMathJax, obsidian.renderMath, obsidian.finishRenderMath];
  obsidian.loadMathJax = async () => {}; obsidian.finishRenderMath = async () => {};
  obsidian.renderMath = (s: string) => { seen.push(s); return node("span"); };
  return (async () => {
    try {
      const r = draw("$x^2$ and $\\href{http://127.0.0.1:9/}{y}$\n\n$$\n\\frac{1}{2}\n$$");
      assert.match(textOf(r), /\\href\{http/);
      await new Promise((f) => setTimeout(f, 20));
      assert.deepEqual(seen, ["x^2", "\\frac{1}{2}"]);
    } finally { [obsidian.loadMathJax, obsidian.renderMath, obsidian.finishRenderMath] = saved; }
  })();
});

test("a formula MathJax made is thrown away when it holds anything that could load", () => {
  const el = (tagName: string, attributes: any = {}, children: any[] = []) => ({ tagName, attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })), children });
  assert.ok(mathElementIsPlain(el("MJX-CONTAINER", { class: "MathJax", jax: "CHTML", style: "font-size: 100%;" }, [el("MJX-MATH", {}, [el("MJX-C", { class: "mjx-c31" })])])));
  // What Obsidian's own MathJax made of some 55 formulas, both versions in use (recorded, not made up).
  for (const [version, made] of Object.entries(require("./fixtures/mathjax-made.json") as Record<string, string[][]>)) {
    assert.ok(made.length > 40, version);
    for (const [tag, name, value] of made) assert.ok(mathElementIsPlain(el(tag, name ? { [name]: value } : {})), `${version}: ${tag} ${name}=${value}`);
  }
  for (const bad of [el("IMG", { src: "http://x" }), el("IMG"), el("IFRAME"), el("LINK"), el("svg"), el("MJX-MI", { style: "background: url(http://x)" }), el("MJX-MI", { style: "background-image: image-set('x')" }), el("A", { href: "http://x" }), el("MJX-MI", { onclick: "x" }), el("MJX-MI", { style: "background:u\\72l(x)" })]) {
    assert.ok(!mathElementIsPlain(el("MJX-CONTAINER", {}, [bad])));
  }
});

test("random text made of dangerous pieces never leaves the list, and loses no visible word", () => {
  let seed = 20261226; const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const bits = ["![", "](", ")", "[[", "]]", "![[", "`", "```", "~~~", "\n", "\n\n", "> ", "- ", "  ", "    ", "1. ", "<img src=http://127.0.0.1:9/x>", "<br>", "http://127.0.0.1:9/a", "javascript:x", "$", "$$", "\\", "*", "**", "_", "|", "|-|-|", "\n|---|---|\n",
    "# ", "[!note]", "dataviewjs", "==", "~~", "&#60;", "<", ">", "\t", "word", " ", "\r\n", "\u0000", "\u2028"];
  for (let i = 0; i < 4000; i++) {
    let s = ""; const n = 1 + rnd(24); for (let k = 0; k < n; k++) s += bits[rnd(bits.length)];
    try { const r = draw(s); assert.ok(textOf(r).split("word").length >= s.split("word").length || /\[\[|\]\(|```|~~~|\[!/.test(s), "a word is missing"); }
    catch (e: any) { e.message += `\ntext: ${JSON.stringify(s)}`; throw e; }
    assert.equal(typeof answerToNote(s), "string");
  }
});

test("long hostile text is drawn quickly", () => {
  const N = 60000;
  for (const [name, s] of Object.entries({
    stars: "*a ".repeat(N / 3), brackets: "[".repeat(N), links: "[a](".repeat(N / 4), wiki: "[[".repeat(N / 2), ticks: Array.from({ length: 340 }, (_, i) => "`".repeat(i + 1)).join(" "), quotes: ">".repeat(N), quotes2: "> ".repeat(N / 2),
    dollars: "$a ".repeat(N / 3), lists: Array.from({ length: 300 }, (_, i) => " ".repeat(i * 2) + "- a").join("\n"), table: ("|" .repeat(300) + "\n").repeat(200), slashes: "\\".repeat(N), hr: "- ".repeat(N / 2) + "x", hash: "#".repeat(N) + " ".repeat(N) + "x",
    lt: "<".repeat(N), urls: "http://".repeat(N / 7), under: "_a_".repeat(N / 3), mixed: "*_~~==[`".repeat(N / 8), spaces: "a" + " ".repeat(N) + "b", fences: "```a\n".repeat(N / 5), amp: "&".repeat(N), math: "$$\n".repeat(N / 3), seps: "```\n" + "\u2028".repeat(N) + "\n```", seps2: "```\n" + "\u2029 ".repeat(N / 2) + "=\n```", close: "]".repeat(N), lines: "a\n".repeat(N / 2), brs: "<br>".repeat(N / 4), wiki2: "[[".repeat(N) + "]]",
  })) {
    const t = process.hrtime.bigint(); draw(s); answerToNote(s); const ms = Number(process.hrtime.bigint() - t) / 1e6;
    assert.ok(ms < 1500, `${name}: ${Math.round(ms)} ms`);
  }
});

test("names of computers in a text", () => {
  for (const [text, names] of Object.entries({
    "see www.bank.example, or a.b.cc": ["www.bank.example", "a.b.cc"], "1.2.3.4 1.2.3.4.5 1.2.3": ["1.2.3.4", "1.2.3.4"], "1.1.1.1.com": ["1.1.1.1"], "a.b.c": [], "a.bb.c": ["a.bb"],
    "...a.bb..cc.d...": ["a.bb"], "x_a.bb/c.dd:e.ff@g.hh": ["a.bb", "c.dd", "e.ff", "g.hh"], "\u94f6\u884c.\u4e2d\u56fd": ["\u94f6\u884c.\u4e2d\u56fd"], "e.g. i.e. 3.14 v2.14.5": ["3.14", "v2.14"], "1.2.3.4.5.6.7.8": ["1.2.3.4", "5.6.7.8"], "a\u0301.b\u0301": ["a\u0301.b\u0301"], "a.\u{20000}": [], "": [],
  })) assert.deepEqual(_namesIn(text), names, text);
});

test("links with very long words are drawn quickly, and show where they lead", () => {
  // The search for names of websites in the words must not grow with the square of their length. One sign can stand for "a.m.".
  for (const [name, w] of Object.entries({ dots: "b.".repeat(30000), signs: "\u33c2".repeat(8000), fullStops: "a\u3002".repeat(8000), hidden: "b\u034f.".repeat(8000) })) for (const url of ["https://e.com/x", "mailto:a@e.com"]) {
    const t = process.hrtime.bigint(), out = JSON.stringify(parseAnswer(`[${w}](${url})`)), ms = Number(process.hrtime.bigint() - t) / 1e6;
    assert.ok(ms < 300, `${name}: ${Math.round(ms)} ms`);
    assert.match(out, / \((?:a@)?e\.com\)/, name);
  }
  // Many links whose words are just short enough to be searched, in letters that take longer.
  for (const w of ["\u4e2d.", "b.", "\u33c2", "1.", "a\u3002", "\u3315", "\u3316", "\u4e2d", "-"]) for (const end of ["", ".com"]) {
    const t = process.hrtime.bigint(); parseAnswer(`[${w.repeat(290).slice(0, 290)}${end}](https://e.com/x) `.repeat(200)); const ms = Number(process.hrtime.bigint() - t) / 1e6;
    assert.ok(ms < 700, `many ${w}${end}: ${Math.round(ms)} ms`);
  }
  // Words of an ordinary length stay as they are.
  assert.doesNotMatch(JSON.stringify(parseAnswer(`[${"some words ".repeat(20)}](https://e.com/x)`)), /\(e\.com\)/);
});

test("an exported answer, opened as a note, has nothing to load or run", () => {
  const out = answerToNote("![p](http://127.0.0.1:9/x.png) <img src=http://127.0.0.1:9/y> ![[N]] `$= dv.x` <% tp.x %>\n\n```dataviewjs\nfetch()\n```\n\n```js\na <% b\n```\n\n- **b** [l](https://example.com)\n\n| a |\n|---|\n| b\\|c |");
  assert.doesNotMatch(out, /!\[/);                       // no picture, no embed
  assert.doesNotMatch(out, /<img/);                      // HTML is escaped
  assert.doesNotMatch(out, /dataviewjs/);
  assert.doesNotMatch(out, /<%/);                        // Templater reads the raw file
  assert.doesNotMatch(out, /`\s*\$?=/);                  // Dataview's inline code
  assert.match(out, /```js\n/);
  assert.match(out, /- \*\*b\*\* \[l\]\(https:\/\/example\.com\)/);
  assert.match(out, /\| b\\\|c \|/);
  // Inside a quote Obsidian's editor ends code at any fence-like line: no fence there, in a callout and a notice neither.
  for (const t of ["> ```\n> ~~~\n> ![a](http://127.0.0.1:9/x)\n> ```", "> 1. ```\n>    ![[N]]\n>    ```", "> [!note]\n> ```dataviewjs\n> <b>x\n> ```", "- > ```\n  > ![[N]]\n  > ```"]) {
    const o = answerToNote(t);
    assert.doesNotMatch(o, /```|~~~|(^|[^\\])!\[|<b/m, t);
  }
  const notice = answerToNote("```\n~~~\n![a](http://127.0.0.1:9/x)\n```\n\n$$\nx\n$$", true);
  assert.doesNotMatch(notice, /```|~~~|(^|[^\\])!\[|\$\$/m); assert.ok(notice.split("\n").every((l: string) => l.startsWith(">")));
  // Read again by the same parser it says the same.
  const plain = "# T\n\none **two** *three*\n\nfour `x`\n\n- a\n- b\n  - c\n\n> q\n\n```js\nx\n```\n\n1. one\n2. two";
  assert.deepEqual(shapes(answerToNote(plain)), shapes(plain));
  // Templater, Dataview, Bases and searches: each spelling known to work, in the raw note and once it's drawn.
  for (const t of ["<%+ tp.x %>", "&lt;%+ tp.x %>", "<\\%+ tp.x %>", "<%%+ x", "```x\n<%* a %>\n```", "`<%+ a %>`"]) {
    const o = answerToNote(t);
    assert.doesNotMatch(o, /(<|&lt;)\\?%/, t);
    assert.doesNotMatch(textOf(draw(o)), /<%/, t);
  }
  for (const w of ["dataview", "dataviewjs.x", "&#100;ataviewjs", "&#0100;ataviewjs", "x&#12;language-dataviewjs", "query", "base", "tasks", "js&#12;language-query"]) {
    assert.match(answerToNote("```" + w + "\nbody\n```"), /^```text\nbody\n```$/, w);
    assert.match(answerToNote("~~~ " + w + "\nbody\n~~~"), /^```text\nbody\n```$/, w);
  }
  for (const t of ["`= this.x`", "` = this.x`", "`\u00a0$= x`", "`\ufeff= x`"]) assert.match(answerToNote(t), /(?:`|<code>)\u200b/, t);
  for (const t of ["<code>= this.x</code>", "<span class=\"internal-embed\" src=\"N\"></span>", "![x](Some%20note)", "![x](Note&num;a.png)", "![[N]]"]) {
    const o = answerToNote(t);
    assert.doesNotMatch(o, /!\[|</, t);
  }
  // Found with Obsidian's own parser (scripts/note-parser-check.ts): a "!" in front of a link makes it a picture again.
  for (const t of ["\\\\![a](http://127.0.0.1:9/x)", "wow![[N]]", "!!<http://127.0.0.1:9/x>", "&#33;[a](http://127.0.0.1:9/x)"]) assert.doesNotMatch(answerToNote(t), /(^|[^\\])!\[/m, t);
  // A formula stands there as it was written: Obsidian's own MathJax would draw it, and that can build other signs.
  assert.equal(answerToNote("$a < b$"), "\\$a &lt; b\\$");
  for (const t of ["$![a](http://127.0.0.1:9/x)$", "$<img src=x>$", "$x ![[N]]$", "$x `= y`$", "a $$x<br>y$$"]) {
    const o = answerToNote(t);
    assert.ok(!/(^|[^\\])!\[/.test(o) && !o.includes("<") && !o.includes("`="), `${t} became ${o}`);
  }
  // A fence inside the code can't end the block early.
  const tricky = "````\n```\n![x](http://127.0.0.1:9/z)\n````";
  assert.deepEqual(shapes(answerToNote(tricky).replace(/\u200b/g, "")), shapes(tricky));
});

// Dataview looks for "key:: value" in the DRAWN note, where every escape is gone, and draws the value again as markdown:
// an embed, a picture or a query comes back to life. So no two colons may touch in an exported note, however they get together.
const asDrawn = (note: string) => note.replace(/\0/g, "").replace(/&(?:colon|#0*58|#x0*3a);?/gi, ":").replace(/%%[^]*?%%/g, "").replace(/\\(?=[!-/:-@[-`{-~])/g, "");
const FIELDS = ["see:: x", "see\\:: x", "see:\\: x", "see&#58;: x", "see:&#58; x", "see&#x3a;&#0058; x", "see&colon;: x", "see&colon;&colon; x", "see\\&colon\\;: x", "see:%%x%%: x", "see:%%\nx\n%%: x", "see:\0: x", "see:\\\0: x",
  "see:**:** x", "see:%%%%: x", "see:::: x", "`see::` x", "`see:`: x", "[see::](http://e.com/a::b) x", "[see](http://e.com/a&colon;&colon;b) x", "[[N::M]] x", "[[N|a::b]] x", "$see::$ x", "see $: :$ x", "see $$: :$$ x", "see $\\def\\x{:}\\x\\x$ x", "see $:\\!:$ x", "http://e.com/a::b x"];

test("no two colons touch in an exported note, in code neither: Dataview would draw what follows again", () => {
  const places = [(f: string) => `(${f} ![[N]])`, (f: string) => `[${f} \\!\\[\\[N]]]`, (f: string) => `(a:: (${f} !&#91;&#91;N&#93;&#93;))`, (f: string) => `- (${f} &#96;= this.x&#96;)`, (f: string) => `# (${f} !\\[\\[N]])`, (f: string) => `- # (${f} N)`,
    (f: string) => `| a |\n|---|\n| (${f} !\\[\\[N]]) |`, (f: string) => `> [!note] (${f} N)\n> (${f} N)`, (f: string) => `\`(${f} ![[N]])\``, (f: string) => `- x\n  \`\`\`js\n  // (${f} ![[N]])\n  \`\`\``, (f: string) => `\`\`\`\n(${f} ![[N]])\n\`\`\``, (f: string) => `    (${f} ![[N]])`, (f: string) => `> \`\`\`\n> (${f} ![[N]])\n> \`\`\``];
  for (const f of FIELDS) for (const [i, at] of places.entries()) for (const quoted of [false, true]) {
    const o = answerToNote(at(f), quoted);
    assert.doesNotMatch(o, /::/, `${f} in place ${i}: ${JSON.stringify(o)}`);
    assert.doesNotMatch(asDrawn(o), /::/, `${f} in place ${i}, once drawn: ${JSON.stringify(o)}`);
    assert.ok(!o.includes("\0"), "a browser drops this sign, so what it kept apart would touch");
  }
  // Too long to be read as markdown: the same rules.
  const long = "a::b \0 :\0: \n= x\n" + "word ".repeat(90_000);
  for (const quoted of [false, true]) { const o = answerToNote(long, quoted); assert.doesNotMatch(asDrawn(o), /::/); assert.ok(!o.includes("\0")); assert.doesNotMatch(o, /^(?:> )?\s*=/m); }
  // The words stay what they were, but for the invisible sign.
  assert.equal(answerToNote("```cpp\nstd::string s;\n```").replace(/\u200b/g, ""), "```cpp\nstd::string s;\n```");
  assert.equal(answerToNote("a: b, 12:30, C:\\x").replace(/\u200b/g, ""), "a: b, 12:30, C:\\\\x");
  assert.ok(!answerToNote("a: b, 12:30").includes("\u200b"), "one colon alone stays as it is");
  // Links still lead to the same place; an address of numbers only would break, so it stands as text.
  assert.match(answerToNote("[l](https://e.com/a::b?c=d&e=f)"), /^\[l\]\(https:\/\/e\.com\/a:%3Ab\?c=d&e=f\)$/);
  assert.equal(answerToNote("[l](https://e.com/?a&colon;&colon;b&x;c)"), "[l](https://e.com/?a&amp;colon;&amp;colon;b&amp;x;c)");
  assert.doesNotMatch(answerToNote("[l](http://[::1]/x)"), /\]\(/);
});

test("no line of code in an exported note begins with a query", () => {
  for (const q of ["= this.x", "$= dv.x", "=x", "== x", "  = x", "\t$= x", "\u00a0= x", "\ufeff= x", "\u200b= x"]) for (const c of [`\`\`\`\n${q}\n\`\`\``, `\`\`\`js\n\n\n${q}\n\`\`\``, `\`\`\`\na\n${q}\nb\n${q}\n\`\`\``, `    ${q}`, `- a\n\n  \`\`\`\n  ${q}\n  \`\`\``, `$$\n${q}\n$$`, `\`${q}\``]) {
    const o = answerToNote(c);
    for (const l of o.split("\n")) assert.doesNotMatch(l, /^[\s`]*\$?=/, `${JSON.stringify(c)} became ${JSON.stringify(o)}`);
    if (/^`{3}/.test(c)) assert.match(o, /\u200b\$?=/);
  }
  assert.equal(answerToNote("```js\na = 1;\nb\n```"), "```js\na = 1;\nb\n```");
});

test("what an exported note is made of doesn't join to something new, and code needs no list around it", () => {
  const F = "```", U = "http://127.0.0.1:9/x", W = "\u2060";
  // Obsidian loses each of these fences, or one of its versions does: code in a list is lines of text, as in a quote.
  for (const t of [`1. - ${F}\n     - ![x](${U})\n     ${F}`, `- a\n\n  ${F}js\n  x\n\n\n  ![x](${U})\n  ${F}`, `- > a\n  >\n  5. ${F}\n     # ![x](${U})\n     ${F}`, `- $$\n  ![x](${U})\n  $$`, `- a\n\n      ![x](${U})`, `> - ${F}\n>   ![x](${U})\n>   ${F}`]) {
    const o = answerToNote(t);
    assert.doesNotMatch(o, /`{3}|~{3}|(^|[^\\])!\[/m, `${t} became ${o}`);
    assert.match(o, /!\\\[x\\\]/, "the code's words are still there");
  }
  assert.match(answerToNote("- > a\n  >\n  5. b"), /> a\n\n {2}5\. b/); // else the list would be more of the quote
  assert.equal(answerToNote("- a\n  - b\n  - c\n- d"), "- a\n  - b\n  - c\n- d");
  assert.match(answerToNote(`a\n\n${F}js\nx\n${F}`), /^a\n\n```js\nx\n```$/);
  // Invisible signs are taken out of a link's words; what stood on both sides doesn't touch then.
  assert.doesNotMatch(answerToNote(`[a\n~~${W}~~dataview\nLIST\n~~${W}~~\nb](http://e.com)`), /~{3}/);
  assert.doesNotMatch(answerToNote("[``a ` b `= this.file.name` c``" + W + "`z`](http://e.com)"), /```/);
  for (const t of [`[~~a~~${W}~~b~~](http://e.com)`, `[==a==${W}==b==](http://e.com)`, `[~~\\~~~](http://e.com)`]) assert.doesNotMatch(answerToNote(t), /(?<!\\)~{3}|={3}/, t);
  for (const t of [`[a\n~~${W}~~\nb](http://e.com)`, "[a<br><br>b](http://e.com)", "**a<br>&#32;<br>b**"]) assert.doesNotMatch(answerToNote(t), /\n\s*\n/, t);
  assert.equal(answerToNote("**a *b* c** ***d***").replace(/\u200b/g, ""), "**a *b* c** ***d***");
  for (const t of ["&[#60;%+ x %>](http://[::1]/)", "&[lt;%+ x %>](http://[::1]/)", `[&${W}~~${W}~~#60;%+ x %>](http://e.com)`]) assert.doesNotMatch(answerToNote(t), /&#?(?:60|lt);%|&(?=#60)/, t);
  // A [[link]] with such a sign in it is text for Obsidian, and what stands in it would be markdown.
  for (const c of ["\u2028", "\u2029"]) for (const t of [`[[$: :$${c}]]`, `[[N${c}$x$|y]]`, `a${c}b`, `\`a${c}b\``, `${F}\na${c}b\n${F}`, `[[N${encodeURIComponent(c)}|y]]`, `[x&#${c.charCodeAt(0)};y](N)`, `[x](<N${encodeURIComponent(c)}>)`, `[x](http://e.com/&#${c.charCodeAt(0)};a)`, `a&#x${c.charCodeAt(0).toString(16)};b`]) assert.ok(!answerToNote(t).includes(c), t);
  // Obsidian ends a mark at the first sign for it, in code as well; what stands behind it would be free.
  for (const m of ["**", "*", "__", "_", "~~", "=="]) for (const c of ["`` a" + m + "`= this.file.name` b ``", "`a" + m + " $: :$ b`", "`a" + m + "%%b`", "`a" + m + "|<b>`"]) for (const t of [`${m}${c}${m}`, `- ${m}x ${c}${m}`, `[${c}](http://e.com)`, `| ${m}${c}${m} |\n|---|`]) {
    const o = answerToNote(t);
    assert.match(o, /<code>[^`*_~=$%|<]*<\/code>/, `${t} became ${o}`);
  }
  assert.equal(answerToNote("`a_b = c * d` and `plain`"), "`a_b = c * d` and `plain`"); // without a mark in the line as it is
  assert.equal(answerToNote("**x** `plain`"), "**x** <code>plain</code>");
  // Obsidian doesn't end each mark where Gryphon does.
  for (const t of ["_*_``b`*`&`_`x` `==`==", "==[==``== ```](http://e.)`)`a` `==`", "**`%`*``*`*`==`=="]) assert.doesNotMatch(answerToNote(t), /(?<!\\)`/, t);
  assert.equal(answerToNote("**`<%= x %>`**"), "**<code>\u200b&#60;\u200b&#37;&#61; x &#37;&#62;</code>**");
  // What becomes text is escaped together with its neighbours: two "%" that meet would begin a comment.
  for (const t of ["%[[a$|%]]", "%[%](http://[::1]/)", "[[a$|%]]%", "[[a$|%]][[b$|%]]", `[a%~~${W}~~%b](http://e.com)`, "**%[[a$|%]]**", "%[[a%%|%]]", "`x`%[[a$|%]]"]) assert.doesNotMatch(answerToNote(`${t}\n\n${F}\n%%\n![x](${U})\n${F}`).split(F)[0], /(?<!\\)%%/, t);
  assert.doesNotMatch(answerToNote("&[[a$|#60;%+ x %>]]"), /(?<!amp;)#60/);
  assert.equal(answerToNote("a &**b**"), "a &amp;**b**"); // whatever comes behind it
  assert.doesNotMatch(answerToNote("![[[a$|[N]]]](http://e.com)"), /(?<!\\)!\[/);
  for (const t of ["[[$: :$|y]]", "[[a $5]] [[b $6]]", "[[a %%b|y]]", "[x](<$: :$>)", "[x](%24:%20:%24)"]) assert.doesNotMatch(answerToNote(t), /\[\[|(?<!\\)\$|(?<!\\)%%/, t);
  // Should a link break, its address holds no embed either.
  assert.equal(answerToNote("[l](http://e.com/![[N]]?a[]=1)"), "[l](http://e.com/!%5B%5BN%5D%5D?a%5B%5D=1)");
  // Mermaid and other languages that something draws are plain text in a note.
  for (const w of ["mermaid", "Mermaid", "mermaid x", "query", "math", "tikz"]) assert.match(answerToNote(`${F}${w}\ngraph TD; A["#58;#58;"]\n${F}`), /^```text\n/, w);
  assert.doesNotMatch(answerToNote(`[a ~~${W}~~ b](http://e.com)`), /~/);
  // Addresses and headings still lead there.
  assert.equal(answerToNote("see [[Budget $5|this note]]"), "see this note (Budget \\$5)");
  assert.equal(answerToNote("[l](https://e.com/a\u00a0b)"), "[l](https://e.com/a%C2%A0b)");
  assert.equal(answerToNote("[l](https://e.com/a:%%b%20c)"), "[l](https://e.com/a:%25%25b%20c)");
  assert.equal(answerToNote("[[Note#std::string|s]]"), "[[Note#std: :string|s]]"); // Obsidian reads ":" in a heading's link as a space
});

test("code in an exported note is harmless without its block, too", () => {
  const F = "```", U = "http://127.0.0.1:9/x";
  // Obsidian's editor loses the block behind such a list: "5. 55. " and then a link, indented.
  for (const [t, bad] of [[`![x](${U})`, /!\\*\[/], ["![[N]]", /!\\*\[/], ["!\\[x]", /!\\*\[/], [`<img src=${U}>`, /<[a-z/!?]/i], ["</p><!-- x", /<[a-z/!?]/i], ["`= x` ` $= y`", /`\s*\$?=/], ["~~~dataview\nLIST\n~~~", /~~~[a-z]/], [">     = x\n- [ ] a\t$= y", /( {4}|\t)\$?=/], ["> ``` dataview", /```\s*[a-z]/], ["$\\style{background:url(x)}{y}$", /\\style/], ["$\\href{x}{y} \\def\\x{y} \\U{3A} \\bbox[background:url(x)]{y}\\newthing{x}$", /\\(?:href|def|U|bbox|newthing)/], ["-  \t = x\n> \u00a0 \u00a0= y\n-\t \t$= z\n-     = v", /(?:[^\S\n]{4,}|\t[^\S\n]*)\$?=/], ["&#60;%+ x &lt;% &#x3C;\\% &#060% <&#37; &lt;&percnt; &LT;%", /(?:<|&(?:lt|#0*60|#x0*3c);?)\\?(?:%|&(?:percnt|#0*37))/i], ["a\n$$\nb$$$", /\$\$/], [">= x\n > $= y", /^[\s>]*\$?=/m], ["= x", /^=/m]] as [string, RegExp][]) {
    const o = answerToNote(`a\n\n${F}${F[0]}\n${t}\n${F}${F[0]}`), body = o.split("\n").slice(3, -1).join("\n");
    assert.match(t, bad); assert.doesNotMatch(body, bad, `${t} became ${o}`);
    assert.equal(body.replace(/\u200b/g, ""), t, "nothing but the invisible sign is added");
  }
  for (const t of ["a < b && c[0] != x", "const a = `x ${b}`;", "echo $HOME \\n \\alpha", "$\\frac{a}{b}$", "x   = 1", "a\tb"]) assert.equal(answerToNote(`${F}js\n${t}\n${F}`), `${F}js\n${t}\n${F}`);
});

test("very long and very deep answers are drawn and exported, too", () => {
  for (const u of ["```\n" + "`".repeat(379_000) + " =\n```", "```\n" + "\\".repeat(190_000) + "!".repeat(189_000) + "\n```", "```\n" + "! ".repeat(189_000) + "\n```", "```\na" + " ".repeat(379_000) + "b\n```", "```\n$" + "\\a".repeat(189_000) + "$\n```", "```\n" + "\\a".repeat(189_000) + "\n```", "```\n" + "\\a".repeat(95_000) + "$" + "\\a".repeat(94_000) + "\n```", "```\n" + "\\a".repeat(94_000) + "$$" + "a".repeat(180_000) + "\n```", "a b\n", "`a`b ", "**a** ", "[a](http://e.com) ", "a\n\n", "[[N]]"]) {
    const s = u.repeat(Math.floor(380_000 / u.length)), t = process.hrtime.bigint(); answerToNote(s);
    const ms = Number(process.hrtime.bigint() - t) / 1e6; assert.ok(ms < 2500, `${JSON.stringify(u)}: ${Math.round(ms)} ms`);
  }
  for (const [a, b] of [["*a **b ", "c** d*"], ["~~a ==b ", "c== d~~"], ["_a ", "_ "], ["> ", ""], ["- ", ""]]) for (const n of [1500, 20_000]) {
    const s = a.repeat(n) + "word" + b.repeat(n);
    assert.match(textOf(draw(s)), /word/); assert.match(answerToNote(s), /word/);
  }
  for (const c of ["*", "_"]) for (const n of [7, 1000, 50_000]) {
    const s = c.repeat(n) + "word" + c.repeat(n), d = draw(s);
    assert.equal(textOf(d), s); assert.match(answerToNote(s), /word/); assert.equal(all(d, "strong").length, 0);
  }
  assert.equal(all(draw("***word***"), "strong").length, 1);
  assert.ok(all(draw("*a ".repeat(300) + "**bold** x"), "strong").length === 1, "marks after many open ones still count");
});

test("a formula stands in an exported note as it was written, and still is a formula in the chat", () => {
  for (const t of ["$x^2$", "$$x^2$$", "$$\nx^2\n$$", "a $\\frac{1}{2}$ b", "- $x$", "| $x$ |\n|---|\n| $y$ |", "> $$\n> x\n> $$", "$\\def\\x{:}$"]) {
    const o = answerToNote(t);
    assert.doesNotMatch(o, /(^|[^\\])\$/, `${t} became ${o}`);
    assert.doesNotMatch(textOf(draw(o)).replace(/\$/g, ""), /^$/);
    assert.ok(all(draw(o), "span").length === 0, `${t} is a formula again: ${o}`);
  }
  assert.equal(all(draw("$x^2$"), "span").length, 1);
  assert.match(answerToNote("$$\nx^2\n$$"), /^```text\nx\^2\n```$/);
});

test("the chat uses it everywhere: new, streaming, loaded, collapsed, refusal, export", () => {
  const src = require("fs").readFileSync(require.resolve("../src/chat-view"), "utf8");
  assert.equal((src.match(/drawAnswer\(/g) || []).length, 5);
  const { GryphonChatView } = require("../src/chat-view");
  const v: any = Object.create(GryphonChatView.prototype);
  Object.assign(v, { plugin: { settings: { model: "m" } }, cumulativeCost: 0, _stripContextBlock: (t: string) => t, messages: [{ role: "user", text: "pasted ![u](http://127.0.0.1:9/u) <iframe src=x> <%* a %>\n\n$$" }, { role: "assistant", text: "![a](http://127.0.0.1:9/x)" }, { role: "system", text: "no\n![b](http://127.0.0.1:9/y)" }] });
  const out = v._formatExportMarkdown();
  assert.doesNotMatch(out, /(^|[^\\])!\[|<iframe|<%|&lt;%|^\$\$/m);
  assert.match(out, /^> no$/m);
});
