/**
 * Reads the markdown of an answer into a plain tree. No Obsidian, no elements: answer-view.ts draws the tree, and
 * writes it back as text for exported notes.
 *
 * An answer can be steered by a web page or a note the assistant read, so the tree has no place for anything that loads
 * or runs: a picture and an embed are links, HTML is text, a code block's language is only a word.
 * Every step is linear in the text, or close to it; a very deep structure ends as text.
 */
export type Inline = {
    t: "text";
    text: string;
} | {
    t: "code";
    text: string;
} | {
    t: "math";
    text: string;
    display: boolean;
} | {
    t: "br";
} | {
    t: "strong" | "em" | "del" | "mark";
    kids: Inline[];
} | {
    t: "link";
    href: string;
    kids: Inline[];
} | {
    t: "note";
    target: string;
    kids: Inline[];
};
export interface ListItem {
    task: "" | "open" | "done";
    kids: Block[];
    tight: boolean;
}
export type Block = {
    t: "p";
    kids: Inline[];
} | {
    t: "h";
    level: number;
    kids: Inline[];
} | {
    t: "code";
    lang: string;
    text: string;
} | {
    t: "math";
    text: string;
} | {
    t: "hr";
} | {
    t: "quote";
    kids: Block[];
} | {
    t: "callout";
    kind: string;
    title: Inline[];
    kids: Block[];
} | {
    t: "list";
    ordered: boolean;
    start: number;
    items: ListItem[];
} | {
    t: "table";
    align: string[];
    head: Inline[][];
    rows: Inline[][][];
};
export declare function parseAnswer(text: string): Block[];
/**
 * Every name in the words that could be a computer's: four numbers, or parts with dots between them, the last one of two
 * signs or more. Part by part: one pattern for it would begin anew at each part, which takes the square of the length.
 */
export declare function _namesIn(words: string): string[];
/** A web or mail address as it may be clicked, or "" for everything else (obsidian:, file:, javascript:, …). */
export declare function webAddress(raw: string): string;
/** The note a relative link names, or "" when it isn't one: another protocol, another computer (//host, \\host). */
export declare function noteTarget(raw: string): string;
export declare function parseInline(s: string, inLink?: boolean): Inline[];
export declare function inlineText(kids: Inline[]): string;
