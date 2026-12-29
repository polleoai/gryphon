export declare function drawAnswer(text: string, el: HTMLElement): void;
/** Only commands and environments from the list, so nothing in it can open, load, style or define anything. */
export declare function texIsPlain(tex: string): boolean;
/** The second look, at what MathJax made: its own elements, with attributes that load nothing. */
export declare function mathElementIsPlain(el: Element): boolean;
/**
 * The answer as markdown that loads and runs nothing when Obsidian draws the note, with other plugins' code reading it.
 *
 * What counts is the drawn note. Dataview looks there for "key:: value", in code as well, when every escape is gone, and
 * draws the value again as markdown. So no two colons touch in a note, however they would get together, and no line of
 * code begins with "=", which is a query. And nothing is safe only because it's code: Obsidian doesn't see each block and
 * each piece of code that Gryphon sees.
 */
export declare function answerToNote(text: string, quoted?: boolean): string;
