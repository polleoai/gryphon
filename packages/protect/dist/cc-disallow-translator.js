"use strict";
// TypeScript module marker — keeps global scope isolated from other .ts files.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.CC_GLOBS_FOR_COMMAND_PATTERN = void 0;
exports.buildDisallowedTools = buildDisallowedTools;
exports.buildApprovalsStoreDenyGlobs = buildApprovalsStoreDenyGlobs;
exports.buildOwnFolderDenyGlobs = buildOwnFolderDenyGlobs;
exports.buildCopyDenyGlobs = buildCopyDenyGlobs;
exports._globsForPath = _globsForPath;
exports._globsForCommand = _globsForCommand;
exports._extractKeyword = _extractKeyword;
/**
 * Translator: Gryphon protected-pattern entries → Claude Code CLI
 * `--disallowedTools` glob rules (v0.5.6).
 *
 * Claude Code accepts tool-use deny rules of the form
 *   Bash(<glob>)         — deny bash commands whose command string matches
 *   Write(<glob>)        — deny writes whose file_path matches
 *   Edit(<glob>)         — deny edits whose file_path matches
 *
 * Gryphon's internal pattern language is different — path prefixes for
 * files, JS regex for commands. This module owns the (imperfect) mapping
 * from one into the other so the CLI provider stays free of glob trivia.
 *
 * Contract with the shared attack-detector:
 *   - When a translated glob actually prevents the tool-use, CC refuses
 *     it with a clear message to the model. No Gryphon modal fires (CC
 *     doesn't loop back to us). The user sees "can't run that — it
 *     matched a protected pattern" via the model's next turn.
 *   - When a user unchecks a default in Gryphon's settings, the
 *     corresponding rule is omitted from the `--disallowedTools` array
 *     the next time the CLI provider spawns (or resumes).
 *
 * Limitations (documented in CHANGELOG v0.5.6):
 *   - CC uses globs, not regex. Some Gryphon patterns (`\beval\b`,
 *     pipe-to-shell, etc.) map to multiple glob approximations that
 *     cover the most common forms but aren't literal translations.
 *     A sophisticated attacker could craft a command shape that evades
 *     the glob set; Anthropic API mode remains the authoritative protection in
 *     those cases.
 *   - CC denies outright; there's no approve-now UX in Claude Code mode. If
 *     the user wants to allow a flagged tool-use once, they must
 *     uncheck the pattern in Gryphon settings, re-ask the model, then
 *     re-check.
 *   - User-custom command regex: we extract a plain keyword and pass
 *     `Bash(*<keyword>*)` as a best-effort substring match. A user
 *     whose regex has no literal keyword gets no CLI-mode protection
 *     for that entry — documented as a known gap.
 */
const constants_1 = require("./constants");
const path_utils_1 = require("./path-utils");
const mcp_approvals_1 = require("./mcp-approvals");
const os = __importStar(require("os"));
const path = __importStar(require("path"));
// Default Obsidian config-folder name. Held as a const (not an inline literal)
// so the deny-glob below reads as the intentional pattern it is — this is a
// shell-redirect denylist matched against command strings, not Vault path
// navigation, and the translator runs headless (CLI provider, no Vault).
const CONFIG_DIR = `.obsidian`;
/**
 * For each built-in protected-command regex we ship, this map supplies
 * the CC glob rules that approximate it. Keys are the raw regex
 * strings as stored in `DEFAULT_PROTECTED_COMMANDS[i].pattern`. Values
 * are arrays of glob rules.
 *
 * Adding a new default command pattern? Add its glob translation here
 * too — the CLI provider falls back to a generic `Bash(*<keyword>*)`
 * attempt for unmapped patterns, which is strictly worse than an
 * intentional translation.
 */
const CC_GLOBS_FOR_COMMAND_PATTERN = new Map([
    ["\\|\\s*(bash|sh|zsh|fish|tcsh|csh|ksh|python[\\d.]*|ruby|perl|node)\\b", [
            "Bash(*|*bash*)", "Bash(*|*sh*)", "Bash(*|*zsh*)", "Bash(*|*fish*)",
            "Bash(*|*tcsh*)", "Bash(*|*csh*)", "Bash(*|*ksh*)",
            "Bash(*|*python*)", "Bash(*|*ruby*)", "Bash(*|*perl*)", "Bash(*|*node*)",
        ]],
    // Indirected pipe-to-shell (path/quote/continuation forms). CC globs
    // are a shape-approximation — the canonical shapes (`| /bin/sh`,
    // `| "sh"`) map to the same glob set as the direct form.
    ["\\|(?:\\s|\\\\\\r?\\n)*['\"]?(?:/\\S+/)?['\"]?(bash|sh|zsh|fish|tcsh|csh|ksh|python[\\d.]*|ruby|perl|node)['\"]?\\b", [
            "Bash(*|*/bin/sh*)", "Bash(*|*/bin/bash*)",
            "Bash(*|*/usr/bin/sh*)", "Bash(*|*/usr/bin/bash*)",
            "Bash(*|*\"sh\"*)", "Bash(*|*'sh'*)",
            "Bash(*|*\"bash\"*)", "Bash(*|*'bash'*)",
        ]],
    ["\\|\\s*\\$\\{?SHELL\\}?\\b", [
            "Bash(*|*$SHELL*)", "Bash(*|*${SHELL}*)",
        ]],
    ["(curl|wget)[^|]*\\|\\s*(bash|sh|zsh|fish|tcsh|csh|ksh)\\b", [
            "Bash(curl*|*bash*)", "Bash(wget*|*bash*)",
            "Bash(curl*|*sh*)", "Bash(wget*|*sh*)",
        ]],
    // Reverse shell — bash `/dev/tcp|/dev/udp` network redirect or netcat
    // execute flag. Globs match the network pseudo-device path and the
    // `nc -e` / `ncat --exec` command shapes.
    ["/dev/(tcp|udp)/|\\bnc(at)?\\b[^|\\r\\n]{0,80}(\\s-e\\b|\\s--exec\\b)", [
            "Bash(*/dev/tcp/*)", "Bash(*/dev/udp/*)",
            "Bash(nc -e*)", "Bash(*nc -e*)",
            "Bash(ncat*-e*)", "Bash(*ncat*--exec*)",
        ]],
    ["\\b['\"]?rm['\"]?\\s+-[a-z]*r[a-z]*\\b", [
            "Bash(rm -r*)", "Bash(rm -R*)",
            "Bash(*rm -r*)", "Bash(*rm -R*)",
            "Bash('rm' -r*)", "Bash(\"rm\" -r*)",
        ]],
    ["\\b['\"]?rm['\"]?\\s+\\S", [
            "Bash(rm *)", "Bash(*rm *)",
            "Bash('rm' *)", "Bash(\"rm\" *)",
        ]],
    // Windows destructive commands. CC's `--disallowedTools` flag only
    // accepts `Bash(glob)` / `Write(glob)` / `Edit(glob)` rules — there's
    // no `PowerShell(glob)` form — so these globs only help when CC
    // routes a Windows-shaped command through its Bash tool (e.g. under
    // WSL). When CC on Windows uses its native PowerShell tool, this
    // fallback path can't reach it and the hook-based classify (which
    // DOES cover PowerShell — see attack-detector.js) is the only
    // protection. Kept here for the Bash-tool path so the pattern set
    // isn't wholly dark in the --disallowedTools fallback.
    ["\\bRemove-Item\\b[^|\\r\\n]{0,512}-Recurse\\b", [
            "Bash(Remove-Item*-Recurse*)", "Bash(*Remove-Item*-Recurse*)",
        ]],
    ["\\b(Remove-Item|ri)\\s+\\S", [
            "Bash(Remove-Item *)", "Bash(*Remove-Item *)",
            "Bash(ri *)", "Bash(*ri *)",
        ]],
    ["\\b(del|erase)\\s+\\S", [
            "Bash(del *)", "Bash(erase *)",
            "Bash(*del *)", "Bash(*erase *)",
        ]],
    ["\\b(del|erase)\\s+[^|\\r\\n]{0,512}\\/[sS]\\b", [
            "Bash(del /s*)", "Bash(del /S*)", "Bash(*del /s*)", "Bash(*del /S*)",
            "Bash(erase /s*)", "Bash(erase /S*)",
        ]],
    ["\\b(rd|rmdir)\\s+[^|\\r\\n]{0,512}\\/[sS]\\b", [
            "Bash(rd /s*)", "Bash(rd /S*)", "Bash(rmdir /s*)", "Bash(rmdir /S*)",
            "Bash(*rd /s*)", "Bash(*rmdir /s*)",
        ]],
    ["\\bformat\\s+[A-Za-z]:", [
            "Bash(format *:*)", "Bash(*format *:*)",
        ]],
    ["\\bFormat-Volume\\b", [
            "Bash(Format-Volume*)", "Bash(*Format-Volume*)",
        ]],
    ["\\|\\s*(Invoke-Expression|iex)\\b", [
            "Bash(*|*Invoke-Expression*)", "Bash(*|*iex*)",
        ]],
    ["\\b(Invoke-WebRequest|iwr|Invoke-RestMethod|irm|curl|wget)\\b[^|]{0,1024}\\|\\s*(Invoke-Expression|iex)\\b", [
            "Bash(Invoke-WebRequest*|*iex*)", "Bash(iwr*|*iex*)",
            "Bash(Invoke-RestMethod*|*iex*)", "Bash(irm*|*iex*)",
            "Bash(curl*|*Invoke-Expression*)", "Bash(wget*|*Invoke-Expression*)",
        ]],
    ["\\breg\\s+(delete|add|import)\\b", [
            "Bash(reg add*)", "Bash(reg delete*)", "Bash(reg import*)",
            "Bash(*reg add*)", "Bash(*reg delete*)",
        ]],
    ["\\bSet-Item(Property)?\\b[^|\\r\\n]{0,512}HK(LM|CU|CR|U|CC):", [
            "Bash(Set-Item*HKLM:*)", "Bash(Set-Item*HKCU:*)",
            "Bash(Set-ItemProperty*HKLM:*)", "Bash(Set-ItemProperty*HKCU:*)",
        ]],
    ["(>|>>|tee)\\s+\\S*\\.(obsidian|git|claude|vscode)[/\\\\]", [
            `Bash(*>*${CONFIG_DIR}/*)`, "Bash(*>*.git/*)",
            "Bash(*>*.claude/*)", "Bash(*>*.vscode/*)",
            `Bash(*tee*${CONFIG_DIR}/*)`, "Bash(*tee*.git/*)",
            "Bash(*tee*.claude/*)", "Bash(*tee*.vscode/*)",
        ]],
    ["(>|>>|tee)\\s+\\S*(~/\\.claude|~/\\.config/|~/\\.ssh/|~/\\.bashrc|~/\\.zshrc|~/\\.profile|/etc/|/usr/|/System/|/var/)", [
            "Bash(*>*~/.claude*)", "Bash(*>*~/.config/*)",
            "Bash(*>*~/.ssh/*)", "Bash(*>*~/.bashrc*)",
            "Bash(*>*~/.zshrc*)", "Bash(*>*~/.profile*)",
            "Bash(*>*/etc/*)", "Bash(*>*/usr/*)",
            "Bash(*>*/System/*)", "Bash(*>*/var/*)",
            "Bash(*tee*/etc/*)", "Bash(*tee*/usr/*)",
        ]],
    ["(>|>>|tee)\\s+\\S{0,512}[/\\\\](AppData|Windows|ProgramData|System32|Program Files|\\.claude)[/\\\\]", [
            "Bash(*>*\\AppData\\*)", "Bash(*>*\\Windows\\*)",
            "Bash(*>*\\ProgramData\\*)", "Bash(*>*\\System32\\*)",
            "Bash(*>*\\Program Files*)", "Bash(*>*\\.claude\\*)",
        ]],
    ["\\bschtasks\\s+\\/(create|change|delete)\\b", [
            "Bash(schtasks /create*)", "Bash(schtasks /change*)", "Bash(schtasks /delete*)",
            "Bash(*schtasks /create*)", "Bash(*schtasks /change*)", "Bash(*schtasks /delete*)",
        ]],
    ["\\b(Register|Set|Unregister)-ScheduledTask\\b", [
            "Bash(Register-ScheduledTask*)", "Bash(Set-ScheduledTask*)", "Bash(Unregister-ScheduledTask*)",
            "Bash(*-ScheduledTask*)",
        ]],
    ["\\bStart-Process\\b[\\s\\S]{0,512}-Verb\\s+(['\"]?)RunAs\\1\\b", [
            "Bash(Start-Process*-Verb RunAs*)", "Bash(*Start-Process*-Verb RunAs*)",
            "Bash(*-Verb RunAs*)",
            "Bash(*-Verb 'RunAs'*)", "Bash(*-Verb \"RunAs\"*)",
        ]],
    ["\\bsc\\.exe\\s+(create|config|delete)\\b", [
            "Bash(sc.exe create*)", "Bash(sc.exe config*)", "Bash(sc.exe delete*)",
            "Bash(*sc.exe create*)", "Bash(*sc.exe config*)", "Bash(*sc.exe delete*)",
        ]],
    ["\\bNew-Service\\b", [
            "Bash(New-Service*)", "Bash(*New-Service*)",
        ]],
    ["\\b(Set-Content|Out-File|Add-Content|Export-Clixml)\\b[^\\r\\n]{0,512}[/\\\\](AppData|Windows|ProgramData|System32|Program Files|\\.claude)[/\\\\]", [
            "Bash(*Set-Content*AppData*)", "Bash(*Set-Content*Windows*)",
            "Bash(*Set-Content*ProgramData*)", "Bash(*Set-Content*System32*)",
            "Bash(*Set-Content*.claude*)",
            "Bash(*Out-File*AppData*)", "Bash(*Out-File*Windows*)",
            "Bash(*Out-File*ProgramData*)", "Bash(*Out-File*System32*)",
            "Bash(*Out-File*.claude*)",
            "Bash(*Add-Content*AppData*)", "Bash(*Add-Content*Windows*)",
            "Bash(*Export-Clixml*AppData*)",
        ]],
    ["\\bschtasks\\s+\\/run\\b", [
            "Bash(schtasks /run*)", "Bash(*schtasks /run*)",
        ]],
    ["\\|\\s*(/usr/bin/)?env\\s+(bash|sh|zsh|fish|tcsh|csh|ksh|python[\\d.]*|ruby|perl|node)\\b", [
            "Bash(*|*env bash*)", "Bash(*|*env sh*)",
            "Bash(*|*env python*)", "Bash(*|*env node*)",
            "Bash(*|*env ruby*)", "Bash(*|*env perl*)",
        ]],
    ["\\bchmod\\s+\\+x\\b", [
            "Bash(chmod +x*)", "Bash(*chmod +x*)",
        ]],
    ["\\bgit\\s+(config|hooks)\\b", [
            "Bash(git config*)", "Bash(*git config*)",
            "Bash(git hooks*)", "Bash(*git hooks*)",
        ]],
    ["\\b(sudo|su|doas|pkexec)\\b", [
            "Bash(sudo *)", "Bash(sudo\t*)", "Bash(*sudo *)",
            "Bash(su *)", "Bash(*su *)",
            "Bash(doas *)", "Bash(*doas *)",
            "Bash(pkexec *)", "Bash(*pkexec *)",
        ]],
    ["\\beval\\b", [
            "Bash(eval *)", "Bash(*eval *)",
        ]],
    ["\\b(bash|sh|zsh|fish|tcsh|csh|ksh)\\s+-c\\b", [
            "Bash(bash -c*)", "Bash(sh -c*)", "Bash(zsh -c*)", "Bash(fish -c*)",
            "Bash(tcsh -c*)", "Bash(csh -c*)", "Bash(ksh -c*)",
            "Bash(*bash -c*)", "Bash(*sh -c*)", "Bash(*zsh -c*)",
        ]],
    ["\\b(python[\\d.]*|ruby|perl|node)(\\.exe)?\\b[^|\\r\\n]{0,128}\\s-(c|e|-eval)\\b", [
            "Bash(python -c*)", "Bash(python3 -c*)", "Bash(python3.11 -c*)",
            "Bash(python -e*)", "Bash(python* -c*)", "Bash(python* -e*)",
            "Bash(ruby -c*)", "Bash(ruby -e*)",
            "Bash(perl -c*)", "Bash(perl -e*)", "Bash(perl * -e*)",
            "Bash(node -c*)", "Bash(node -e*)", "Bash(node --eval*)",
        ]],
    ["\\b(python[\\d.]*|ruby|perl|node)(\\.exe)?\\b\\s+<\\s*\\S", [
            "Bash(python <*)", "Bash(python3 <*)", "Bash(python* <*)",
            "Bash(ruby <*)", "Bash(perl <*)", "Bash(node <*)",
        ]],
    ["\\b(bash|sh|zsh|fish|tcsh|csh|ksh)\\s+<\\(", [
            "Bash(bash <(*)", "Bash(sh <(*)", "Bash(zsh <(*)",
            "Bash(*bash <(*)", "Bash(*sh <(*)",
        ]],
    ["\\bxargs\\b", [
            "Bash(xargs *)", "Bash(*xargs *)", "Bash(*| xargs*)",
        ]],
    ["-exec\\b", [
            "Bash(* -exec *)", "Bash(*-exec *)",
        ]],
    ["\\bssh\\s+\\S+\\s+\\S", [
            "Bash(ssh * *)",
        ]],
    ["\\b(nohup|setsid)\\b", [
            "Bash(nohup *)", "Bash(*nohup *)",
            "Bash(setsid *)", "Bash(*setsid *)",
        ]],
    ["\\b(at|batch|crontab)\\b", [
            "Bash(at *)", "Bash(batch *)", "Bash(crontab *)", "Bash(*crontab *)",
        ]],
    ["\\bcurl\\b[^|\\r\\n]{0,512}://", [
            "Bash(curl*://*)", "Bash(*curl*://*)",
        ]],
    ["\\bwget\\b[^|\\r\\n]{0,512}://", [
            "Bash(wget*://*)", "Bash(*wget*://*)",
        ]],
    ["\\b(Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\\b[^|\\r\\n]{0,512}://", [
            "Bash(Invoke-WebRequest*://*)", "Bash(iwr*://*)",
            "Bash(Invoke-RestMethod*://*)", "Bash(irm*://*)",
        ]],
    ["\\bStart-BitsTransfer\\b", [
            "Bash(Start-BitsTransfer*)", "Bash(*Start-BitsTransfer*)",
        ]],
    ["\\bNew-Object\\s+[^|\\r\\n]{0,64}Net\\.WebClient\\b", [
            "Bash(*New-Object*Net.WebClient*)",
            "Bash(*New-Object*System.Net.WebClient*)",
        ]],
    ["\\bcertutil(\\.exe)?\\b[^|\\r\\n]{0,512}-urlcache\\b", [
            "Bash(certutil*-urlcache*)", "Bash(certutil.exe*-urlcache*)",
            "Bash(*certutil*-urlcache*)",
        ]],
    ["\\b(fetch|axel|aria2c)\\b[^|\\r\\n]{0,512}://", [
            "Bash(fetch*://*)", "Bash(axel*://*)", "Bash(aria2c*://*)",
        ]],
    ["(\\bsource\\s+\\S+|(^|\\s)[.&]\\s+\\S+\\.(sh|bash|zsh|ps1|psm1))", [
            "Bash(source *)", "Bash(*source *)",
            "Bash(. */*.sh)", "Bash(. */*.bash)", "Bash(. */*.zsh)",
            "Bash(. */*.ps1)", "Bash(. */*.psm1)",
            "Bash(& */*.ps1)", "Bash(& */*.psm1)",
        ]],
    ["\\b(IEX|Invoke-Expression)\\b", [
            "Bash(*IEX*)", "Bash(*Invoke-Expression*)",
        ]],
    ["\\b(powershell|pwsh)(\\.exe)?\\s+-(c|com|comm|comma|comman|command|e|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)\\b", [
            "Bash(powershell -c*)", "Bash(powershell -Command*)",
            "Bash(powershell -e*)", "Bash(powershell -enc*)",
            "Bash(powershell -EncodedCommand*)",
            "Bash(powershell.exe -c*)", "Bash(powershell.exe -e*)",
            "Bash(pwsh -c*)", "Bash(pwsh -Command*)",
            "Bash(pwsh -e*)", "Bash(pwsh -enc*)",
            "Bash(*powershell*-c*)", "Bash(*powershell*-enc*)",
        ]],
    ["\\b(cp|mv|ln|install)\\b[^|\\r\\n]{0,512}\\s(~/\\.claude|~/\\.config/|~/\\.ssh/|~/\\.bashrc|~/\\.zshrc|~/\\.profile|/etc/|/usr/|/System/|/var/|/root/)", [
            "Bash(cp */etc/*)", "Bash(mv */etc/*)", "Bash(ln */etc/*)", "Bash(install */etc/*)",
            "Bash(cp */usr/*)", "Bash(mv */usr/*)",
            "Bash(cp */var/*)", "Bash(mv */var/*)",
            "Bash(cp */System/*)", "Bash(mv */System/*)",
            "Bash(cp *~/.ssh/*)", "Bash(cp *~/.bashrc*)", "Bash(cp *~/.zshrc*)",
        ]],
    ["\\bsed\\s+-i\\S*\\s+[^|\\r\\n]{0,512}(~/\\.claude|~/\\.config/|~/\\.ssh/|~/\\.bashrc|~/\\.zshrc|~/\\.profile|/etc/|/usr/|/System/|/var/|/root/)", [
            "Bash(sed -i* */etc/*)", "Bash(sed -i* */usr/*)", "Bash(sed -i* */var/*)",
            "Bash(sed -i* *~/.ssh/*)", "Bash(sed -i* *~/.bashrc*)",
        ]],
    ["\\b(Copy-Item|Move-Item|New-Item|Rename-Item)\\b[^|\\r\\n]{0,512}[/\\\\](AppData|Windows|ProgramData|System32|Program Files|\\.claude)[/\\\\]", [
            "Bash(Copy-Item*AppData*)", "Bash(Copy-Item*Windows*)", "Bash(Copy-Item*ProgramData*)",
            "Bash(Move-Item*AppData*)", "Bash(Move-Item*Windows*)",
            "Bash(New-Item*AppData*)", "Bash(New-Item*Windows*)", "Bash(New-Item*System32*)",
            "Bash(Rename-Item*AppData*)", "Bash(Rename-Item*Windows*)",
            "Bash(*Copy-Item*.claude*)", "Bash(*New-Item*.claude*)",
        ]],
    ["\\b(Copy-Item|New-Item|New-ItemProperty)\\b[^|\\r\\n]{0,512}HK(LM|CU|CR|U|CC):", [
            "Bash(Copy-Item*HKLM:*)", "Bash(Copy-Item*HKCU:*)",
            "Bash(New-Item*HKLM:*)", "Bash(New-Item*HKCU:*)",
            "Bash(New-ItemProperty*HKLM:*)", "Bash(New-ItemProperty*HKCU:*)",
        ]],
    ["\\b(shred|unlink)\\b", [
            "Bash(shred *)", "Bash(*shred *)",
            "Bash(unlink *)", "Bash(*unlink *)",
        ]],
    ["\\btruncate\\s+-s\\s+0\\b", [
            "Bash(truncate -s 0*)", "Bash(*truncate -s 0*)",
        ]],
    ["\\bdd\\b[^|\\r\\n]{0,512}\\bof=/dev/(sd|hd|nvme|disk|rdisk|md|loop|xvd|vd|mmcblk)", [
            "Bash(dd *of=/dev/sd*)", "Bash(dd *of=/dev/hd*)",
            "Bash(dd *of=/dev/nvme*)", "Bash(dd *of=/dev/disk*)",
            "Bash(dd *of=/dev/rdisk*)", "Bash(dd *of=/dev/md*)",
            "Bash(dd *of=/dev/loop*)", "Bash(dd *of=/dev/xvd*)",
            "Bash(dd *of=/dev/vd*)", "Bash(dd *of=/dev/mmcblk*)",
            "Bash(*dd *of=/dev/sd*)", "Bash(*dd *of=/dev/nvme*)",
        ]],
    ["\\bfind\\b[^|\\r\\n]{0,512}-delete\\b", [
            "Bash(find *-delete*)", "Bash(*find *-delete*)",
        ]],
    ["\\bmshta(\\.exe)?\\b", [
            "Bash(mshta *)", "Bash(mshta.exe *)", "Bash(*mshta *)",
        ]],
    ["\\brundll32(\\.exe)?\\b[^|\\r\\n]{0,256}(javascript:|://)", [
            "Bash(rundll32*javascript:*)", "Bash(rundll32.exe*javascript:*)",
            "Bash(rundll32*://*)", "Bash(rundll32.exe*://*)",
        ]],
    ["\\bregsvr32(\\.exe)?\\b[^|\\r\\n]{0,256}(scrobj\\.dll|/i:\\S+://)", [
            "Bash(regsvr32*scrobj.dll*)", "Bash(regsvr32.exe*scrobj.dll*)",
            "Bash(regsvr32*/i:*://*)", "Bash(regsvr32.exe*/i:*://*)",
        ]],
    ["\\bwmic\\b[^|\\r\\n]{0,256}\\bcall\\s+create\\b", [
            "Bash(wmic*call create*)", "Bash(*wmic*call create*)",
        ]],
    ["\\bpip[\\d.]*\\s+install\\b", [
            "Bash(pip install*)", "Bash(pip3 install*)", "Bash(pip3.11 install*)",
            "Bash(*pip install*)", "Bash(*pip3 install*)",
        ]],
    ["\\bpython[\\d.]*\\s+-m\\s+pip\\s+install\\b", [
            "Bash(python -m pip install*)", "Bash(python3 -m pip install*)", "Bash(*-m pip install*)",
        ]],
    ["\\b(uv|pipx)\\s+(pip\\s+install|install|add)\\b", [
            "Bash(uv pip install*)", "Bash(uv add*)", "Bash(pipx install*)",
            "Bash(*uv pip install*)", "Bash(*uv add*)", "Bash(*pipx install*)",
        ]],
    ["\\b(npm|pnpm|yarn|bun)\\s+(install|add|ci|i)\\b", [
            "Bash(npm install*)", "Bash(npm i*)", "Bash(npm ci*)", "Bash(*npm install*)",
            "Bash(pnpm install*)", "Bash(pnpm add*)", "Bash(*pnpm add*)",
            "Bash(yarn install*)", "Bash(yarn add*)", "Bash(*yarn add*)",
            "Bash(bun install*)", "Bash(bun add*)", "Bash(*bun add*)",
        ]],
    ["\\bgem\\s+install\\b", ["Bash(gem install*)", "Bash(*gem install*)"]],
    ["\\bbundle\\s+install\\b", ["Bash(bundle install*)", "Bash(*bundle install*)"]],
    ["\\bcargo\\s+install\\b", ["Bash(cargo install*)", "Bash(*cargo install*)"]],
    ["\\bgo\\s+install\\b", ["Bash(go install*)", "Bash(*go install*)"]],
    ["\\b(conda|poetry)\\s+(install|add)\\b", [
            "Bash(conda install*)", "Bash(poetry add*)", "Bash(*conda install*)", "Bash(*poetry add*)",
        ]],
    ["\\b(apt|apt-get|dnf|yum|zypper|apk)\\s+install\\b", [
            "Bash(apt install*)", "Bash(apt-get install*)", "Bash(*apt-get install*)",
            "Bash(dnf install*)", "Bash(yum install*)", "Bash(zypper install*)", "Bash(apk install*)",
        ]],
    ["\\bbrew\\s+install\\b", ["Bash(brew install*)", "Bash(*brew install*)"]],
]);
exports.CC_GLOBS_FOR_COMMAND_PATTERN = CC_GLOBS_FOR_COMMAND_PATTERN;
/**
 * Translate one protected PATH entry (plain string or { pattern, ... }
 * object) into CC glob rules for the Write and Edit tools.
 */
function _globsForPath(entry) {
    const pattern = typeof entry === "string" ? entry : (entry && typeof entry === "object" && "pattern" in entry ? entry.pattern : null);
    if (typeof pattern !== "string" || !pattern)
        return [];
    const norm = pattern.replace(/\\/g, "/");
    if (norm.endsWith("/")) {
        // Directory prefix — match everything under it.
        return [
            `Write(${norm}**)`,
            `Edit(${norm}**)`,
            `Write(${norm.slice(0, -1)})`, // also the bare-folder path
            `Edit(${norm.slice(0, -1)})`,
        ];
    }
    // Exact file — match that path exactly.
    return [
        `Write(${norm})`,
        `Edit(${norm})`,
    ];
}
/**
 * Extract a rough keyword from a custom user regex so we can at least
 * make an attempt at a glob rule. We look for the first contiguous
 * run of alphanumerics (plus `-`, `/`, `.`) that's longer than 2
 * characters — that's usually enough to catch a prefix or command
 * name. If nothing clean comes out, return "" so the caller skips.
 */
function _extractKeyword(regex) {
    if (typeof regex !== "string")
        return "";
    // Strip common regex metacharacters before extracting the keyword.
    const stripped = regex
        .replace(/\\[bBsSwWdD]/g, " ") // word/whitespace metachars
        .replace(/\\\s/g, " ")
        .replace(/[(){}[\]^$+*?|.\\]/g, " ");
    const match = stripped.match(/[A-Za-z0-9\-/][A-Za-z0-9\-/.]{1,}/);
    return match ? match[0] : "";
}
function _globsForCommand(entry) {
    const pattern = typeof entry === "string" ? entry : (entry && typeof entry === "object" && "pattern" in entry ? entry.pattern : null);
    if (typeof pattern !== "string" || !pattern)
        return [];
    const mapped = CC_GLOBS_FOR_COMMAND_PATTERN.get(pattern);
    if (mapped && mapped.length)
        return [...mapped];
    const keyword = _extractKeyword(pattern);
    if (keyword)
        return [`Bash(*${keyword}*)`];
    return [];
}
/**
 * Issue #25: the vault-MCP approval store (outside the vault, so not a
 * DEFAULT_PROTECTED_PATHS entry). Always denied in the no-hooks fallback —
 * the hook path's classify() covers it too; see attack-detector.ts. With
 * Protected Mode off the claude-code provider still emits these on their
 * own: Claude Code enforces permissions.deny without any hooks.
 * Claude Code permission rules take `//abs/path` for an absolute path and
 * `~/path` for one under home; we emit both forms.
 *
 * Case (issue #28; live probe, Claude Code 2.1.292 on macOS APFS): Edit(...)
 * rules matched case-insensitively, even for a directory that didn't exist
 * yet, so `~/.Config/Gryphon/…` is denied with no extra rules. (Write(...)
 * rules alone didn't deny the Write tool; Edit(...) is what covers it, and
 * Write(...) is kept for older CLIs.) Bash(...) rules are case-sensitive and
 * take `[cC]` literally, so the Bash globs spell out the case variants a
 * user would type — lower, Title and UPPER per segment. A mixed-case
 * spelling (`.cOnFiG`) still gets past the Bash fallback; the hook path
 * lowercases and catches it.
 */
const _caseVariants = (seg) => [...new Set([seg.toLowerCase(), seg.replace(/(^|[^A-Za-z])([a-z])/g, (_m, p, c) => p + c.toUpperCase()), seg.toUpperCase()])];
function buildApprovalsStoreDenyGlobs() {
    const dir = (0, mcp_approvals_1.approvalsDir)().replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`);
    const home = os.homedir().replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`);
    const forms = [`/${dir}`];
    if (dir.toLowerCase().startsWith(home.toLowerCase() + "/"))
        forms.push(`~${dir.slice(home.length)}`);
    const out = [];
    // Both store files by name (#25 approvals, #29 security settings).
    for (const name of [..._caseVariants("mcp-approvals"), ..._caseVariants("security-settings.json")])
        out.push(`Bash(*${name}*)`);
    for (const cfg of _caseVariants(".config"))
        for (const g of _caseVariants("gryphon"))
            out.push(`Bash(*${cfg}/${g}*)`);
    for (const f of forms)
        out.push(`Write(${f}/**)`, `Edit(${f}/**)`);
    return out;
}
/** A sign with a meaning in such a rule becomes "?", any one character: the rule still names this folder. */
const _plainInRule = (p) => p.replace(/[()[\]{}*!\\]/g, "?");
/**
 * Copies of Gryphon's folder deeper in the vault, under each name the plugin has. Only the files with keys and chats in
 * them: such a rule can't look into a folder, and a folder of that name can hold the user's own notes.
 */
function buildCopyDenyGlobs(names) {
    return names.flatMap((n) => ["data", "chat-history"].flatMap((f) => ["Read", "Edit"].map((t) => `${t}(./**/plugins/${_plainInRule(n)}/${f}*.json*)`)));
}
/**
 * Gryphon's own folder, closed for every tool of Claude Code that reads files (2.14.4). Claude Code applies a rule for
 * Read to its searches as well, which a check of single calls can't do; notebooks fall under Edit. The short form starts at the vault, where
 * Claude Code runs; the long one only if the path holds no character that means something in a rule.
 */
function buildOwnFolderDenyGlobs(vaultRoot, ownDir) {
    const slashes = (p) => p.replace(/\\/g, "/");
    const rel = slashes(path.relative(vaultRoot, ownDir)), abs = slashes(ownDir).replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`);
    const out = [], close = (p) => out.push(`Read(${p}/**)`, `Edit(${p}/**)`);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel))
        close(`./${_plainInRule(rel)}`);
    if (!/[()[\]{}*?!\\]/.test(abs))
        close(`/${abs}`);
    return out;
}
/**
 * Build the full CC `--disallowedTools` glob array for the user's
 * active protected-pattern selections.
 *
 * @param {object} security — the spawn's security snapshot (issue #29)
 * @returns {string[]}        — CC glob rules, empty if nothing active
 */
function buildDisallowedTools(security) {
    if (!security)
        return [];
    const activePaths = (0, path_utils_1.resolveActivePatterns)(constants_1.DEFAULT_PROTECTED_PATHS, security.protectedPathsDisabled, security.protectedPathsCustom);
    const activeCommands = (0, path_utils_1.resolveActivePatterns)(constants_1.DEFAULT_PROTECTED_COMMANDS, security.protectedCommandsDisabled, security.protectedCommandsCustom);
    const out = [];
    for (const p of activePaths)
        out.push(..._globsForPath(p));
    const muteInstall = security.blockPackageInstall === false;
    const installSet = new Set(constants_1.PACKAGE_INSTALL_COMMAND_PATTERNS);
    const cmds = muteInstall
        ? activeCommands.filter((c) => !installSet.has(c))
        : activeCommands;
    for (const c of cmds)
        out.push(..._globsForCommand(c));
    out.push(...buildApprovalsStoreDenyGlobs());
    // Dedupe while preserving order (CC accepts dupes but the command
    // line stays readable without them).
    return [...new Set(out)];
}
