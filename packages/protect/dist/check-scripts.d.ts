type State = {
    ok: boolean;
    missing: string[];
    changed: string[];
};
type Trusted = {
    ok: true;
    dir: string;
} | (State & {
    ok: false;
    reason: string;
});
/** Whether the folder holds this version's scripts. Runs and writes nothing. */
declare function checkScriptsState(pluginDir: string): State;
/** What to tell the user when it doesn't. */
declare function checkScriptsProblem(pluginDir: string, s?: State): string | null;
/**
 * A folder whose hooks/ holds exactly this version's scripts, for the assistant to
 * run them from. Checked and put right before every start. Never throws.
 */
declare function trustedCheckScripts(pluginDir: string): Trusted;
/** Whether this install has had its check scripts: if they are gone now, that is a fault and not a kind of install. */
declare function checkScriptsWereHere(pluginDir: string): boolean;
export { checkScriptsWereHere, trustedCheckScripts, checkScriptsState, checkScriptsProblem };
