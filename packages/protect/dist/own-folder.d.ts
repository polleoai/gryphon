import { plainWindowsName } from "./path-length";
declare const OWN_FOLDER_REFUSAL: string;
interface OwnFolder {
    /** Whether `p` (absolute) is Gryphon's folder, lies in it, or is one of its files under another name. */
    holds(p: string): boolean;
    /** Whether `p` is a folder above it, inside the vault: a search there would reach it. */
    above(p: string): boolean;
    /** Whether `p` is another plugin's settings file. */
    otherSettings(p: string): boolean;
    /** Whether `p` is the folder of another plugin that has one. */
    otherFolder(p: string): boolean;
    /** For a walk from a folder that isn't closed: whether to leave out this entry. One look at the disk each. */
    leavesOut(full: string, isDirectory: boolean): boolean;
}
type HostLike = {
    absolutePluginDir?: () => string | null;
    manifest?: {
        id?: string;
        dir?: string;
    };
    app?: {
        vault?: {
            configDir?: string;
            adapter?: {
                basePath?: string;
            };
        };
    };
};
/** What the folder may be called: Gryphon's own name, and the id of the plugin it runs in. */
declare const _ids: (host: HostLike | null | undefined) => string[];
/** The folders that are Gryphon's: where Obsidian loaded the running plugin from, its usual place, Gryphon's own usual one, and copies of them. */
declare function ownFolders(vaultRoot: string, plugin: unknown): string[];
declare function ownFolder(ctx: {
    vaultRoot?: unknown;
    plugin?: unknown;
} | null | undefined): OwnFolder;
export { ownFolder, ownFolders, _ids as ownFolderNames, plainWindowsName, OWN_FOLDER_REFUSAL };
export type { OwnFolder };
