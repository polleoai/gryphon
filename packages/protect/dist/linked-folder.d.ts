declare const NAME = "Gryphon's folder, a link out of this vault";
/** Where `place` really is, if that isn't in the vault; null when it is, or when there is no such thing. */
declare function outside(vaultRoot: string, place: string): string | null;
/** The places outside the vault that these folders and files lead to; a file isn't named beside the folder it lies in. */
declare function outsideOf(vaultRoot: string, places: string[]): string[];
/** The first place outside the vault the user hasn't said yes to yet, or null. */
declare function waiting(vaultRoot: string, places: string | string[]): string | null;
/** Of the places something was loaded from: the first without a yes. After the link is gone nobody can say yes to it. */
declare function loadedWithoutYes(vaultRoot: string, from: string[] | undefined): string | null;
declare function allow(vaultRoot: string, real: string): void;
export { NAME, outside, outsideOf, waiting, loadedWithoutYes, allow };
