// Pure helpers: no `vscode` import, so they can be unit tested with node:test.

export interface SceneClass {
	name: string;
	/** 0-based line of the `class` statement. */
	line: number;
}

/** A top-level `class Name(...)` or `class Name:` statement. */
const CLASS_RE = /^class\s+([A-Za-z_]\w*)\s*[(:]/;

/**
 * The scene the cursor is in: the nearest top-level class at or above `cursorLine`.
 * Indented (nested) classes are ignored, matching ManimGL's own lookup.
 */
export function findSceneClass(lines: readonly string[], cursorLine: number): SceneClass | null {
	for (let i = Math.min(cursorLine, lines.length - 1); i >= 0; i--) {
		const m = CLASS_RE.exec(lines[i]);
		if (m) {
			return { name: m[1], line: i };
		}
	}
	return null;
}

/** Every top-level class in the file, for CodeLenses. */
export function findAllClasses(lines: readonly string[]): SceneClass[] {
	const out: SceneClass[] = [];
	lines.forEach((text, line) => {
		const m = CLASS_RE.exec(text);
		if (m) {
			out.push({ name: m[1], line });
		}
	});
	return out;
}

export function isCheckpointComment(line: string, prefix: string): boolean {
	const t = line.trimStart();
	if (!t.startsWith("#")) {
		return false;
	}
	return t.slice(1).trimStart().startsWith(prefix);
}

/**
 * Line where the checkpoint block containing `cursorLine` starts: the closest comment
 * (with the configured prefix) at or above the cursor. Stops at the enclosing class so
 * a block never leaks into the previous scene.
 */
export function findCheckpointStart(lines: readonly string[], cursorLine: number, prefix: string): number | null {
	for (let i = Math.min(cursorLine, lines.length - 1); i >= 0; i--) {
		if (isCheckpointComment(lines[i], prefix)) {
			return i;
		}
		if (CLASS_RE.test(lines[i])) {
			return null;
		}
	}
	return null;
}

export interface CheckpointOptions {
	skip?: boolean;
	record?: boolean;
}

/**
 * What to type into IPython for a block of code, following 3b1b's Sublime plugin:
 * a single line that is not a comment is sent as-is; anything else goes through
 * `checkpoint_paste(...)`, with the block's comment and size echoed for readability.
 */
export function checkpointCommand(code: string, opts: CheckpointOptions = {}): { command: string; direct: boolean } {
	const lines = code.replace(/\s+$/, "").split(/\r?\n/);
	const first = lines[0].trim();
	const startsWithComment = first.startsWith("#");

	if (lines.length === 1 && !startsWithComment && !opts.skip && !opts.record) {
		return { command: first, direct: true };
	}

	const args: string[] = [];
	if (opts.skip) {
		args.push("skip=True");
	}
	if (opts.record) {
		args.push("record=True", "progress_bar=False");
	}
	const comment = startsWithComment ? first : "#";
	const n = lines.length;
	return {
		command: `checkpoint_paste(${args.join(", ")}) ${comment} (${n} line${n === 1 ? "" : "s"})`,
		direct: false,
	};
}

/** Quote one shell argument. `windows` covers PowerShell and cmd. */
export function shellQuote(arg: string, windows: boolean): string {
	if (/^[\w@%+=:,./\\-]+$/.test(arg)) {
		return arg;
	}
	if (windows) {
		return `"${arg.replace(/"/g, '""')}"`;
	}
	return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export interface RunOptions {
	/** Executable, possibly with leading words such as `uv run manimgl`. Used verbatim. */
	executable: string;
	file: string;
	scene: string;
	/** 1-based line to embed at with `-se`; null runs the whole scene. */
	embedLine: number | null;
	extraArgs?: readonly string[];
	windows: boolean;
	/** The terminal runs PowerShell, where a quoted executable needs the `&` call operator. */
	powershell?: boolean;
}

export function runCommand(o: RunOptions): string {
	const exe = o.powershell && /^["']/.test(o.executable) ? `& ${o.executable}` : o.executable;
	const parts = [exe, shellQuote(o.file, o.windows), o.scene];
	if (o.embedLine !== null) {
		parts.push("-se", String(o.embedLine));
	}
	if (o.extraArgs) {
		parts.push(...o.extraArgs);
	}
	return parts.join(" ");
}

/**
 * Python that points ManimGL's clipboard read at a file. checkpoint_paste() calls
 * `pyperclip.paste()` at call time, so swapping the module attribute is enough, and it
 * survives `reload()` because pyperclip is not a user module.
 */
export function pastePatchLine(pasteFile: string): string {
	// JSON string syntax is valid Python string syntax for a path.
	return `__import__("pyperclip").paste = lambda: open(${JSON.stringify(pasteFile)}, encoding="utf-8").read()`;
}

export interface ExecutableInput {
	/** `manimHelper.manimglPath`, trimmed; "" or "manimgl" mean "not really set". */
	configured: string;
	/** Where the setting comes from: workspace/folder settings beat a local .venv, user settings do not. */
	scope: "default" | "user" | "workspace";
	/** `.venv` executables to try, most specific first. */
	venvCandidates: readonly string[];
	exists: (p: string) => boolean;
	windows: boolean;
	isAbsolute: (p: string) => boolean;
}

export interface ExecutableChoice {
	command: string;
	/** Set when the configured path was ignored because it does not exist here. */
	staleConfigured?: string;
}

/**
 * Which manimgl to run. The setting is used verbatim (so `uv run manimgl` works),
 * except that (a) an absolute path that does not exist on this machine, e.g. a Linux
 * path synced to Windows, is ignored, and (b) a user-level setting, which the 0.0.x
 * README suggested pointing at one project's venv, yields to the open project's .venv.
 */
export function chooseExecutable(i: ExecutableInput): ExecutableChoice {
	const venv = i.venvCandidates.find(i.exists);
	const fromVenv = venv ? shellQuote(venv, i.windows) : "manimgl";
	const configured = i.configured;
	if (!configured || configured === "manimgl" || i.scope === "default") {
		return { command: fromVenv };
	}

	const unquoted = configured.replace(/^(["'])(.*)\1$/, "$2");
	const firstWord = configured.split(/\s+/)[0];
	const isPath = i.isAbsolute(unquoted) || i.isAbsolute(firstWord);
	if (isPath && !i.exists(unquoted) && !i.exists(firstWord)) {
		return { command: fromVenv, staleConfigured: configured };
	}
	if (i.scope === "user" && venv) {
		return { command: fromVenv };
	}
	// An existing path with spaces that the user did not quote.
	if (isPath && unquoted === configured && i.exists(configured) && /\s/.test(configured)) {
		return { command: shellQuote(configured, i.windows) };
	}
	return { command: configured };
}

/**
 * ManimGL's checkpoint key for a pasted block: its first line, if that is a comment
 * (CheckpointManager.get_leading_comment, after its rstrip + dedent).
 */
export function checkpointKey(code: string): string {
	const first = code.split(/\r?\n/)[0].trim();
	return first.startsWith("#") ? first : "";
}

/**
 * Mirror of ManimGL's CheckpointManager bookkeeping, so the editor can show which
 * checkpoint comments have a saved state. Pasting a known key reverts to it and drops
 * every key saved after it; an unknown key is saved.
 */
export class CheckpointMirror {
	private keys: string[] = [];

	paste(code: string): void {
		const key = checkpointKey(code);
		if (!key) {
			return;
		}
		const i = this.keys.indexOf(key);
		if (i >= 0) {
			this.keys.length = i + 1;
		} else {
			this.keys.push(key);
		}
	}

	has(key: string): boolean {
		return this.keys.includes(key);
	}

	get saved(): readonly string[] {
		return this.keys;
	}

	clear(): void {
		this.keys = [];
	}
}

// Cursor positioning (ConPTY redraws use it in place of newlines) becomes a line break;
// every other escape sequence is dropped.
const CURSOR_POS_RE = /\x1b\[[0-9;]*[Hf]/g;
const ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[=>78]/g;
const EXCEPTION_RE = /^([A-Za-z_][\w.]*(?:Error|Exception)):\s*(.*)$/;

export interface PythonException {
	type: string;
	message: string;
}

/**
 * Finds the final "SomeError: message" line of Python/IPython tracebacks in raw
 * terminal output, which arrives in arbitrary chunks.
 */
export class ExceptionScanner {
	private partial = "";

	feed(chunk: string): PythonException[] {
		const text = (this.partial + chunk).replace(CURSOR_POS_RE, "\n").replace(ESCAPE_RE, "");
		const lines = text.split(/\r\n|\n|\r/);
		this.partial = lines.pop()!.slice(-4096);
		const found: PythonException[] = [];
		for (const line of lines) {
			const m = EXCEPTION_RE.exec(line.trimEnd());
			if (m) {
				found.push({ type: m[1], message: m[2] });
			}
		}
		return found;
	}
}

/**
 * Checkpoint comments between where the session embedded (everything above that line ran
 * on launch) and `blockStart` whose blocks have not been pasted: likely missing state when
 * the block at `blockStart` fails. Returned top to bottom.
 */
export function unrunCheckpoints(
	lines: readonly string[],
	embedLine: number,
	blockStart: number,
	prefix: string,
	ran: (key: string) => boolean,
): string[] {
	const out: string[] = [];
	for (let i = blockStart - 1; i >= Math.max(embedLine, 0); i--) {
		if (CLASS_RE.test(lines[i])) {
			break;
		}
		if (isCheckpointComment(lines[i], prefix) && !ran(checkpointKey(lines[i]))) {
			out.unshift(lines[i].trim());
		}
	}
	return out;
}
