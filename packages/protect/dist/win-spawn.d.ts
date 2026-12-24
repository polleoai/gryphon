/**
 * Detect a Windows .cmd / .bat shim. Callers gate the wrap on this so
 * the non-Windows / non-shim path stays untouched.
 */
declare function isWindowsShim(commandPath: unknown): boolean;
/**
 * Quote one argument for a `.cmd` file.
 *
 * cmd.exe reads it twice: on its own line, and again where npm's file puts `%*` into
 * a new one. A `^` protects a character only once, so with one of them an `&` in a
 * note's name or in a setting of the vault started a command (through 2.14.2).
 *
 * So text goes between plain quotes, where everything but `%` is just text however
 * often it is read. A quote in the text steps out of them and in again: `"\\^^^""`. Of
 * the three `^` one is left after the first reading and none after the second, so
 * cmd.exe never loses track of the quotes, and the program gets `\\"`, which Node.js and
 * claude.exe read the same (they differ on `""`, and claude.exe would take the text
 * after it as options). That is right for exactly two readings: see _whoGets.
 *
 * `%NAME%` is filled in even inside quotes. `%%cd:~,%` is a `%` and an empty piece of
 * the current folder's name, which breaks every such name.
 */
declare function _quoteArg(arg: string): string;
/**
 * Wrap a `.cmd`/`.bat` invocation so spawn() can run it without
 * shell:true argv munging. Returns `{ command, args, options }` —
 * caller spreads `options` into its own spawn opts:
 *
 *   const wrapped = wrapForCmdShim(this.codexPath, args);
 *   spawn(wrapped.command, wrapped.args, { ...spawnOpts, ...wrapped.options });
 *
 * The function:
 *   1. Collapses newlines in each arg to spaces (cmd.exe truncates
 *      multi-line command lines at the first newline regardless of
 *      quoting).
 *   2. Quotes each arg so that cmd.exe sees only text, both times it
 *      reads the line, and the program gets it unchanged.
 *   3. Wraps the whole command line in an outer pair of quotes (the
 *      `/d /s /c` double-wrap trick) so a quoted argv0 path with
 *      spaces survives.
 *   4. Sets windowsVerbatimArguments so Node doesn't re-escape the
 *      command line we just carefully constructed.
 */
declare function wrapForCmdShim(commandPath: string, args: string[], read?: (file: string) => string | null): {
    command: string;
    args: string[];
    options: {
        windowsVerbatimArguments: boolean;
    };
};
export { isWindowsShim, wrapForCmdShim, _quoteArg, };
