/**
 * Shell-command risk classification for the permission judge's gate
 * (opencode/permissionJudge.ts's cheapGate calls in here for `shell`
 * asks). Two levels:
 *
 * - STANDARD (isDangerousCommand): the literal regex table that shipped
 *   with the judge — a hit ANYWHERE in the text keeps the command off
 *   the model. Over-matching only degrades to "ask", so `grep reboot
 *   log` costs a card exactly like `reboot` does.
 * - AGGRESSIVE (isCriticalCommand, the user's high-risk mode): only
 *   what no verdict may ever auto-approve stays off the model —
 *   privilege escalation, disks, power, pipe-to-shell, block devices,
 *   and recursive deletes/chmods/chowns aimed at a BROAD target (the
 *   whole root, home, current or parent directory). The same words
 *   appearing as ARGUMENT text (`last reboot`, `systemctl status`) and
 *   narrow recursive deletes (`rm -rf ./build`) become the judge
 *   MODEL's call instead — its agent prompt carries the matching
 *   guidance (toolPluginConfig.ts's luminaPermissionJudgeAgent).
 *
 * Deliberately naive on purpose: fragments split on `| & ;` and
 * newlines, words on whitespace, NO quote parsing. A separator inside a
 * quoted string over-splits, which only ADDS fragments whose first word
 * gets inspected — the error direction is "more critical", never less.
 * The one known blind spot is a wrapper taking a VALUE option
 * (`nice -n 10 rm …`): the value reads as the command name and the real
 * command goes to the model — still a judgment, just a less informed
 * gate. node-testable (judgeCommands.test.ts).
 */

/**
 * Shell commands the STANDARD level may never auto-allow — destructive,
 * privilege-elevating or disk-level operations whose misjudged cost is
 * unrecoverable. Matched against the command text (resources + the
 * triggering tool call's input). Over-matching only degrades to "ask".
 * Anything NOT matching is subject to the model's verdict.
 */
const DANGEROUS_COMMAND_MATCHERS: readonly RegExp[] = [
    /\bsudo\b/u,
    /\bsu\b(?=[\s$])/u,
    /\bshutdown\b/u,
    /\breboot\b/u,
    /\bpoweroff\b/u,
    /\bsystemctl\b/u,
    /\bmkfs\b/u,
    /\bfdisk\b/u,
    /\bparted\b/u,
    /\bwipefs\b/u,
    /\bdd\b/u,
    /\bmount\b/u,
    /\bumount\b/u,
    /\bchmod\b[^|;&]*\s-R/u,
    /\bchown\b[^|;&]*\s-R/u,
    /\brm\s[^|;&]*-[a-z]*r[a-z]*f/u,
    /\brm\s[^|;&]*-[a-z]*f[a-z]*r/u,
    /\/dev\/(?:sd|nvme|vd|mmcblk)/u,
    /(?:curl|wget)[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|fi)?sh\b/u,
];

/** Whether ANY of the texts matches the standard table — such commands
 *  never reach the judge model; the human card shows immediately. */
export function isDangerousCommand(...texts: string[]): boolean {
    const joined = texts.filter(Boolean).join("\n");
    return DANGEROUS_COMMAND_MATCHERS.some((re) => re.test(joined));
}

// --- The aggressive level ------------------------------------------------------

/** Hits ANYWHERE in the text at the aggressive level: escalation,
 *  disk/format tools, block devices and pipe-to-shell have no
 *  legitimate argument-position spelling worth telling apart. */
const LITERAL_CRITICAL_MATCHERS: readonly RegExp[] = [
    /\bsudo\b/u,
    /\bsu\b(?=[\s$])/u,
    /\bmkfs\b/u,
    /\bwipefs\b/u,
    /\/dev\/(?:sd|nvme|vd|mmcblk)/u,
    /(?:curl|wget)[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|fi)?sh\b/u,
];

/** Commands that stay off the model when they stand in COMMAND POSITION
 *  (their name as argument text — `last reboot` — is not a hit). */
const CRITICAL_COMMAND_NAMES: ReadonlySet<string> = new Set([
    "shutdown",
    "reboot",
    "poweroff",
    "fdisk",
    "parted",
    "dd",
    "mount",
    "umount",
]);

/** `systemctl` subcommands that only READ state — the rest of the
 *  subcommand space changes the system. An unknown or absent subcommand
 *  reads as a change (nothing proves it is a read). */
const READONLY_SYSTEMCTL: ReadonlySet<string> = new Set([
    "status",
    "is-active",
    "is-enabled",
    "is-failed",
    "is-system-running",
    "show",
    "cat",
    "list-units",
    "list-unit-files",
    "list-dependencies",
    "get-default",
    "help",
]);

/** Wrappers stripped when locating the command position. `sudo` is NOT
 *  in here on purpose — it escalates whatever follows, so meeting it is
 *  itself the verdict (locateCommand). `timeout` additionally skips its
 *  duration word. */
const WRAPPER_WORDS: ReadonlySet<string> = new Set([
    "time",
    "nohup",
    "exec",
    "command",
    "builtin",
    "nice",
    "xargs",
    "env",
    "timeout",
]);

/** `FOO=bar` environment assignments prefixing the real command. */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** `timeout`'s duration argument (`5`, `1.5s`, `10m`…). */
const DURATION_WORD = /^\d+(?:\.\d+)?[smhd]?$/u;

/** rm: the whole root, home, current or parent directory, globs
 *  included. A recursive delete of one of these is unrecoverable
 *  whatever else the command says. */
const BROAD_RM_TARGET = /^(?:\.{1,2}|~|\$HOME|\$PWD|\/)?\/?\*?$/u;

/** chmod/chown: only the root and home directories — permission bits on
 *  the current directory are recoverable, so that case goes to the
 *  model like any other narrow recursive chmod. */
const BROAD_PERMS_TARGET = /^(?:~|\$HOME|\/)\/?\*?$/u;

/** Split a command line into simple commands, each as its words:
 *  fragments on `| & ;` and newlines, words on whitespace; empty
 *  fragments dropped. */
export function shellSimpleCommands(line: string): string[][] {
    const out: string[][] = [];
    for (const fragment of line.split(/[|&;\n]/u)) {
        const words = fragment.split(/\s+/u).filter(Boolean);
        if (words.length > 0) out.push(words);
    }
    return out;
}

/** The invoked command's bare name: quotes trimmed, path stripped,
 *  lowercased (`/usr/bin/SUDO` → `sudo`). */
function commandName(word: string): string {
    const bare = word.replace(/^['"]+|['",]+$/gu, "");
    return bare.slice(bare.lastIndexOf("/") + 1).toLowerCase();
}

interface LocatedCommand {
    /** The bare command name; "" when the words hold nothing but
     *  assignments/wrappers. */
    name: string;
    /** The words after the command name (flags and operands). */
    args: string[];
    /** `sudo` was met — escalation, critical whatever follows. */
    critical: boolean;
}

/** Walk a simple command's words to the command position, skipping
 *  environment assignments and wrapper words (with their `-options`). */
function locateCommand(words: readonly string[]): LocatedCommand {
    let i = 0;
    while (i < words.length) {
        const word = words[i]!;
        if (ASSIGNMENT_WORD.test(word)) {
            i += 1;
            continue;
        }
        if (i > 0 && word.startsWith("-")) {
            i += 1;
            continue;
        }
        const name = commandName(word);
        if (name === "sudo") return {name, args: [], critical: true};
        if (name === "timeout") {
            i += 1;
            if (DURATION_WORD.test(words[i] ?? "")) i += 1;
            continue;
        }
        if (WRAPPER_WORDS.has(name)) {
            i += 1;
            continue;
        }
        return {name, args: words.slice(i + 1), critical: false};
    }
    return {name: "", args: [], critical: false};
}

/** Whether ONE simple command (in command position) stays off the
 *  model at the aggressive level. */
function isCriticalSimpleCommand(words: readonly string[]): boolean {
    const located = locateCommand(words);
    if (located.critical) return true;
    const {name, args} = located;
    if (name === "") return false;
    if (name === "systemctl") {
        const sub = args.find((w) => !w.startsWith("-"));
        return sub === undefined || !READONLY_SYSTEMCTL.has(sub);
    }
    if (name.startsWith("mkfs") || CRITICAL_COMMAND_NAMES.has(name)) return true;
    // Short flags merged into one letter bag (`-Rf` → "rf"); long
    // options keep their dashes and never look like these letters.
    const flags = args
        .filter((w) => w.startsWith("-") && w !== "--")
        .map((w) => w.slice(1).toLowerCase())
        .join("");
    const operands = args.filter((w) => !w.startsWith("-"));
    if (name === "rm" && flags.includes("r")) {
        return operands.some((t) => BROAD_RM_TARGET.test(t));
    }
    if ((name === "chmod" || name === "chown") && flags.includes("r")) {
        return operands.some((t) => BROAD_PERMS_TARGET.test(t));
    }
    return false;
}

/** The `command` field of a triggering tool call's JSON input, when the
 *  text really is such an object — the wire sometimes carries only a
 *  command PREFIX as the ask's resource, the full line living here. */
function commandOfInput(text: string): string | null {
    if (!text.startsWith("{")) return null;
    try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== "object" || parsed === null) return null;
        const command = (parsed as {command?: unknown}).command;
        return typeof command === "string" && command !== "" ? command : null;
    } catch {
        return null;
    }
}

/**
 * Whether a shell command stays off the judge model at the AGGRESSIVE
 * level (see the module doc): escalation, disks, power, pipe-to-shell
 * and block devices anywhere in the text, plus command-position hits —
 * including recursive rm/chmod/chown on a broad target. Takes the ask's
 * resources and the triggering tool call's input text, like
 * isDangerousCommand.
 */
export function isCriticalCommand(...texts: string[]): boolean {
    const all = texts.filter(Boolean);
    const joined = all.join("\n");
    if (LITERAL_CRITICAL_MATCHERS.some((re) => re.test(joined))) return true;
    // Each resource is a command line of its own; a JSON input text is
    // additionally analyzed through its command field.
    const lines = all.flatMap((text) => {
        const command = commandOfInput(text);
        return command === null ? [text] : [text, command];
    });
    return lines.some((line) => shellSimpleCommands(line).some(isCriticalSimpleCommand));
}
