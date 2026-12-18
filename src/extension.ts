import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
	checkpointCommand,
	checkpointKey,
	CheckpointMirror,
	ExceptionScanner,
	unrunCheckpoints,
	chooseExecutable,
	CheckpointOptions,
	findAllClasses,
	findCheckpointStart,
	findSceneClass,
	pastePatchLine,
	runCommand,
} from "./manim";

const SESSION_TERMINAL = "manimgl";
const RENDER_TERMINAL = "manimgl render";
const isWindows = process.platform === "win32";

/** Whether new terminals run PowerShell (the Windows default). */
function usesPowerShell(): boolean {
	return isWindows && /pwsh|powershell/i.test(path.basename(vscode.env.shell));
}

/** The interactive `manimgl ... -se N` run in the session terminal. */
interface Session {
	terminal: vscode.Terminal;
	file: string;
	scene: string;
	/** Whether the pyperclip patch for file-based pasting has been sent. */
	pastePatched: boolean;
	/** True when shell integration reports manimgl's exit, so `alive` can be trusted. */
	tracked: boolean;
	/** 0-based line the scene embedded at (lines above it ran on launch), -1 if unknown. */
	embedLine: number;
	/** The last checkpoint paste, until its error (if any) has been reported. */
	pending?: { uri: vscode.Uri; start: number; end: number };
	/** Checkpoints ManimGL has saved in this session, as far as we have seen. */
	checkpoints: CheckpointMirror;
	/** Resolves when manimgl exits, if shell integration lets us see that. */
	ended: Promise<void>;
	markEnded: () => void;
}

let session: Session | undefined;
let pasteFile: string | undefined;
let statusItem: vscode.StatusBarItem;

function config() {
	return vscode.workspace.getConfiguration("manimHelper");
}

// ---------------------------------------------------------------- terminals

function liveTerminal(name: string): vscode.Terminal | undefined {
	return vscode.window.terminals.find(t => t.name === name && t.exitStatus === undefined);
}

function terminalCwd(doc: vscode.TextDocument): string {
	const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
	if (config().get<string>("terminalCwd") === "workspaceFolder" && folder) {
		return folder.uri.fsPath;
	}
	return path.dirname(doc.uri.fsPath);
}

/** Wait briefly for shell integration on a fresh terminal; it may never come. */
function waitForShellIntegration(terminal: vscode.Terminal, ms = 3000): Promise<boolean> {
	if (terminal.shellIntegration) {
		return Promise.resolve(true);
	}
	return new Promise(resolve => {
		const timer = setTimeout(() => { sub.dispose(); resolve(false); }, ms);
		const sub = vscode.window.onDidChangeTerminalShellIntegration(e => {
			if (e.terminal === terminal) {
				clearTimeout(timer);
				sub.dispose();
				resolve(true);
			}
		});
	});
}

async function getTerminal(name: string, cwd: string): Promise<vscode.Terminal> {
	const existing = liveTerminal(name);
	if (existing) {
		return existing;
	}
	const terminal = vscode.window.createTerminal({ name, cwd });
	await waitForShellIntegration(terminal);
	return terminal;
}

/** Type text into a terminal (into IPython, if that is what is running there). */
function send(terminal: vscode.Terminal, text: string, enter = true) {
	terminal.show(true); // preserveFocus: keep the cursor in the editor
	terminal.sendText(text, enter);
}

// ---------------------------------------------------------------- session

function setSession(s: Session | undefined) {
	session = s;
	if (s) {
		statusItem.text = `$(play-circle) ${s.scene}`;
		statusItem.tooltip = `manimgl session: ${path.basename(s.file)} ${s.scene}\nClick to exit`;
		statusItem.show();
	} else {
		statusItem.hide();
	}
	refreshIndicators();
}

function startSession(terminal: vscode.Terminal, command: string, file: string, scene: string, embedLine: number) {
	let markEnded!: () => void;
	const ended = new Promise<void>(r => (markEnded = r));
	const s: Session = { terminal, file, scene, embedLine, pastePatched: false, tracked: !!terminal.shellIntegration, checkpoints: new CheckpointMirror(), ended, markEnded };
	setSession(s);

	terminal.show(true);
	if (terminal.shellIntegration) {
		const execution = terminal.shellIntegration.executeCommand(command);
		watchOutput(s, execution.read());
		const sub = vscode.window.onDidEndTerminalShellExecution(e => {
			if (e.execution === execution) {
				sub.dispose();
				endSession(s);
			}
		});
	} else {
		terminal.sendText(command);
	}
}

function endSession(s: Session | undefined = session) {
	if (!s) {
		return;
	}
	s.markEnded();
	if (session === s) {
		setSession(undefined);
	}
}

/**
 * Whether a manimgl IPython session is (as far as we can tell) running. A "manimgl"
 * terminal we did not start, e.g. one the user typed manimgl into, is adopted untracked.
 */
function sessionAlive(): boolean {
	if (!session) {
		const t = liveTerminal(SESSION_TERMINAL);
		if (t) {
			let markEnded!: () => void;
			const ended = new Promise<void>(r => (markEnded = r));
			setSession({ terminal: t, file: "", scene: "?", embedLine: -1, pastePatched: false, tracked: false, checkpoints: new CheckpointMirror(), ended, markEnded });
		}
	}
	return !!session && session.terminal.exitStatus === undefined;
}

async function quitSession(): Promise<void> {
	const s = session;
	if (!s || !sessionAlive()) {
		endSession(s);
		return;
	}
	// Same keys as 3b1b's plugin: interrupt whatever is playing, then leave IPython.
	s.terminal.sendText("\x03", false);
	s.terminal.sendText("quit");
	const timeout = new Promise<void>(r => setTimeout(r, s.terminal.shellIntegration ? 5000 : 1500));
	await Promise.race([s.ended, timeout]);
	endSession(s);
}

// ---------------------------------------------------------------- executable

const warnedStale = new Set<string>();

function manimglExecutable(doc: vscode.TextDocument): string {
	const info = config().inspect<string>("manimglPath");
	const workspaceValue = info?.workspaceFolderValue ?? info?.workspaceValue;
	const value = workspaceValue ?? info?.globalValue;
	const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
	const roots = [path.dirname(doc.uri.fsPath), ...(folder ? [folder.uri.fsPath] : [])];
	const choice = chooseExecutable({
		configured: (value ?? "").trim(),
		scope: workspaceValue !== undefined ? "workspace" : value !== undefined ? "user" : "default",
		venvCandidates: roots.map(r => isWindows
			? path.join(r, ".venv", "Scripts", "manimgl.exe")
			: path.join(r, ".venv", "bin", "manimgl")),
		exists: p => fs.existsSync(p),
		isAbsolute: p => path.isAbsolute(p),
		windows: isWindows,
	});
	if (choice.staleConfigured && !warnedStale.has(choice.staleConfigured)) {
		warnedStale.add(choice.staleConfigured);
		vscode.window.showWarningMessage(
			`Manim: manimHelper.manimglPath "${choice.staleConfigured}" does not exist here; using ${choice.command} instead.`,
			"Open Setting",
		).then(pick => {
			if (pick) {
				vscode.commands.executeCommand("workbench.action.openSettings", "manimHelper.manimglPath");
			}
		});
	}
	return choice.command;
}

// ---------------------------------------------------------------- commands

function editorLines(doc: vscode.TextDocument): string[] {
	const lines: string[] = [];
	for (let i = 0; i < doc.lineCount; i++) {
		lines.push(doc.lineAt(i).text);
	}
	return lines;
}

/** Editor and 0-based line to act on: CodeLens passes (uri, line), keybindings pass nothing. */
async function target(uri?: vscode.Uri, line?: number): Promise<{ doc: vscode.TextDocument; line: number } | undefined> {
	if (uri instanceof vscode.Uri && typeof line === "number") {
		const doc = await vscode.workspace.openTextDocument(uri);
		return { doc, line };
	}
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		vscode.window.showErrorMessage("Manim: no active editor.");
		return undefined;
	}
	return { doc: editor.document, line: editor.selection.active.line };
}

async function runScene(uri?: vscode.Uri, lineArg?: number) {
	const t = await target(uri, lineArg);
	if (!t) {
		return;
	}
	const { doc, line } = t;
	await doc.save();

	const scene = findSceneClass(editorLines(doc), line);
	if (!scene) {
		vscode.window.showErrorMessage("Manim: the cursor is not inside a scene class.");
		return;
	}
	const onClassLine = line === scene.line;
	const file = doc.uri.fsPath;

	if (sessionAlive()) {
		const s = session!;
		const same = s.file === file && s.scene === scene.name;
		// Only reload when shell integration confirms manimgl is still running; otherwise
		// `reload(N)` could land in a bare shell.
		if (same && s.tracked && !onClassLine && config().get<boolean>("reloadOnRun")) {
			// ManimGL keeps the window and re-runs the scene up to this line.
			send(s.terminal, `reload(${line + 1})`);
			s.checkpoints.clear();
			s.embedLine = line;
			s.pending = undefined;
			refreshIndicators();
			return;
		}
		// reload() keeps the scene names from launch, so another scene needs a restart.
		await quitSession();
	}

	const terminal = await getTerminal(SESSION_TERMINAL, terminalCwd(doc));
	const command = runCommand({
		executable: manimglExecutable(doc),
		file,
		scene: scene.name,
		embedLine: onClassLine ? null : line + 1,
		windows: isWindows,
		powershell: usesPowerShell(),
	});
	startSession(terminal, command, file, scene.name, onClassLine ? -1 : line);
}

async function reloadScene() {
	const t = await target();
	if (!t) {
		return;
	}
	if (!sessionAlive()) {
		return runScene();
	}
	await t.doc.save();
	send(session!.terminal, `reload(${t.line + 1})`);
	session!.checkpoints.clear();
	session!.embedLine = t.line;
	session!.pending = undefined;
	refreshIndicators();
}

/** Lines the paste would send: the selection (as whole lines), else the checkpoint block up to the cursor. */
function pasteRange(editor: vscode.TextEditor): vscode.Range | null {
	const doc = editor.document;
	const sel = editor.selection;
	if (!sel.isEmpty) {
		const end = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
		return new vscode.Range(sel.start.line, 0, end, doc.lineAt(end).text.length);
	}
	const prefix = config().get<string>("checkpointCommentPrefix") ?? "";
	const start = findCheckpointStart(editorLines(doc), sel.active.line, prefix);
	if (start === null) {
		return null;
	}
	return new vscode.Range(start, 0, sel.active.line, doc.lineAt(sel.active.line).text.length);
}

function codeToPaste(editor: vscode.TextEditor): string | null {
	const range = pasteRange(editor);
	if (!range) {
		const prefix = config().get<string>("checkpointCommentPrefix") ?? "";
		const what = prefix ? `a "#${prefix}" comment` : "a comment";
		vscode.window.showErrorMessage(`Manim: no checkpoint found; start the block with ${what}, or select code.`);
		return null;
	}
	return editor.document.getText(range);
}

async function checkpointPaste(opts: CheckpointOptions = {}) {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		return;
	}
	if (!sessionAlive()) {
		vscode.window.showErrorMessage("Manim: no manimgl session. Run a scene first (Ctrl+Alt+R).");
		return;
	}
	const code = codeToPaste(editor);
	if (code === null) {
		return;
	}
	await editor.document.save();

	const { command, direct } = checkpointCommand(code, opts);
	if (!direct) {
		if (config().get<string>("pasteVia") === "clipboard") {
			await vscode.env.clipboard.writeText(code);
		} else {
			fs.writeFileSync(pasteFile!, code, "utf-8");
			if (!session!.pastePatched) {
				send(session!.terminal, pastePatchLine(pasteFile!));
				session!.pastePatched = true;
			}
		}
	}
	send(session!.terminal, command);
	if (!direct) {
		session!.checkpoints.paste(code);
		refreshIndicators();
	}
	const range = pasteRange(editor)!;
	session!.pending = { uri: editor.document.uri, start: range.start.line, end: range.end.line };
}

/** Reads manimgl's terminal output and reports the error a checkpoint paste raised. */
async function watchOutput(s: Session, output: AsyncIterable<string>) {
	const scanner = new ExceptionScanner();
	try {
		for await (const chunk of output) {
			const errors = scanner.feed(chunk);
			if (errors.length && s.pending) {
				const pending = s.pending;
				s.pending = undefined;
				reportPasteError(s, pending, errors[errors.length - 1].type, errors[errors.length - 1].message);
			}
		}
	} catch {
		// The terminal went away; nothing to report.
	}
}

async function reportPasteError(
	s: Session,
	pending: { uri: vscode.Uri; start: number; end: number },
	type: string,
	message: string,
) {
	let text = `Manim: the pasted block raised ${type}: ${message}`;
	const actions = ["Show Terminal"];
	const RUN = "Rerun scene up to here";
	if (type === "NameError" || type === "AttributeError" || type === "UnboundLocalError") {
		const doc = await vscode.workspace.openTextDocument(pending.uri);
		const prefix = config().get<string>("checkpointCommentPrefix") ?? "";
		const unrun = unrunCheckpoints(editorLines(doc), s.embedLine, pending.start, prefix, k => s.checkpoints.has(k));
		if (unrun.length) {
			const more = unrun.length > 1 ? ` (and ${unrun.length - 1} more)` : "";
			text += `. It may depend on "${unrun[0]}"${more}, which hasn't run this session.`;
			actions.unshift(RUN);
		}
	}
	const choice = await vscode.window.showErrorMessage(text, ...actions);
	if (choice === RUN) {
		// Embed just below the block so it runs too, unless that line starts the next scene.
		const doc = await vscode.workspace.openTextDocument(pending.uri);
		const below = pending.end + 1;
		const line = below < doc.lineCount && !/^class\s/.test(doc.lineAt(below).text) ? below : pending.end;
		runScene(pending.uri, line);
	} else if (choice === "Show Terminal") {
		s.terminal.show();
	}
}

async function exitScene() {
	if (!sessionAlive()) {
		endSession();
		return;
	}
	await quitSession();
}

function stopRendering() {
	if (sessionAlive()) {
		session!.terminal.sendText("\x03", false);
	}
}

async function renderScene(uri?: vscode.Uri, lineArg?: number) {
	const t = await target(uri, lineArg);
	if (!t) {
		return;
	}
	await t.doc.save();
	const scene = findSceneClass(editorLines(t.doc), t.line);
	if (!scene) {
		vscode.window.showErrorMessage("Manim: the cursor is not inside a scene class.");
		return;
	}
	const terminal = await getTerminal(RENDER_TERMINAL, terminalCwd(t.doc));
	const command = runCommand({
		executable: manimglExecutable(t.doc),
		file: t.doc.uri.fsPath,
		scene: scene.name,
		embedLine: null,
		extraArgs: config().get<string[]>("renderArgs") ?? [],
		windows: isWindows,
		powershell: usesPowerShell(),
	});
	send(terminal, command);
}

// ---------------------------------------------------------------- indicators

let activeBlockDeco: vscode.TextEditorDecorationType;
let savedCheckpointDeco: vscode.TextEditorDecorationType;

function isManimDoc(doc: vscode.TextDocument): boolean {
	return doc.languageId === "python" && /\b(manimlib|manim_imports_ext)\b/.test(doc.getText());
}

/**
 * While a session is open: a bar beside the lines the paste would send, and a mark after
 * checkpoint comments ManimGL has saved a state for (pasting them again rewinds).
 */
function refreshIndicators() {
	const on = config().get<boolean>("blockIndicators") && session !== undefined;
	for (const editor of vscode.window.visibleTextEditors) {
		const doc = editor.document;
		if (!on || !isManimDoc(doc)) {
			editor.setDecorations(activeBlockDeco, []);
			editor.setDecorations(savedCheckpointDeco, []);
			continue;
		}
		const block = editor === vscode.window.activeTextEditor ? pasteRange(editor) : null;
		editor.setDecorations(activeBlockDeco, block ? [block] : []);

		const saved: vscode.DecorationOptions[] = [];
		if (session!.file === doc.uri.fsPath && session!.checkpoints.saved.length) {
			for (let i = 0; i < doc.lineCount; i++) {
				const text = doc.lineAt(i).text;
				if (session!.checkpoints.has(checkpointKey(text))) {
					saved.push({
						range: new vscode.Range(i, text.length, i, text.length),
						hoverMessage: "Checkpoint saved: pasting this block again rewinds the scene to here first.",
					});
				}
			}
		}
		editor.setDecorations(savedCheckpointDeco, saved);
	}
}

// ---------------------------------------------------------------- CodeLens

class SceneCodeLensProvider implements vscode.CodeLensProvider {
	private changed = new vscode.EventEmitter<void>();
	onDidChangeCodeLenses = this.changed.event;

	refresh() {
		this.changed.fire();
	}

	provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
		if (!config().get<boolean>("codeLens")) {
			return [];
		}
		const text = doc.getText();
		if (!/\b(manimlib|manim_imports_ext)\b/.test(text)) {
			return [];
		}
		return findAllClasses(text.split(/\r?\n/)).flatMap(c => {
			const range = new vscode.Range(c.line, 0, c.line, 0);
			return [
				new vscode.CodeLens(range, { title: "$(play) Run", command: "extension.manimRunScene", arguments: [doc.uri, c.line] }),
				new vscode.CodeLens(range, { title: "$(record) Render", command: "extension.manimRender", arguments: [doc.uri, c.line] }),
			];
		});
	}
}

// ---------------------------------------------------------------- activation

export function activate(context: vscode.ExtensionContext) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manim-helper-"));
	pasteFile = path.join(dir, "checkpoint.py");

	statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
	statusItem.command = "extension.manimExit";

	const lenses = new SceneCodeLensProvider();

	activeBlockDeco = vscode.window.createTextEditorDecorationType({
		isWholeLine: true,
		borderWidth: "0 0 0 2px",
		borderStyle: "solid",
		borderColor: new vscode.ThemeColor("editorLineNumber.activeForeground"),
	});
	savedCheckpointDeco = vscode.window.createTextEditorDecorationType({
		after: { contentText: "  ↺", color: new vscode.ThemeColor("editorCodeLens.foreground") },
	});

	context.subscriptions.push(
		statusItem,
		activeBlockDeco,
		savedCheckpointDeco,
		vscode.window.onDidChangeTextEditorSelection(refreshIndicators),
		vscode.window.onDidChangeVisibleTextEditors(refreshIndicators),
		vscode.workspace.onDidChangeTextDocument(e => {
			if (session && vscode.window.visibleTextEditors.some(ed => ed.document === e.document)) {
				refreshIndicators();
			}
		}),
		vscode.commands.registerCommand("extension.manimRunScene", runScene),
		vscode.commands.registerCommand("extension.manimReload", reloadScene),
		vscode.commands.registerCommand("extension.manimCheckpointPaste", () => checkpointPaste()),
		vscode.commands.registerCommand("extension.manimRecordedCheckpointPaste", () => checkpointPaste({ record: true })),
		vscode.commands.registerCommand("extension.manimSkippedCheckpointPaste", () => checkpointPaste({ skip: true })),
		vscode.commands.registerCommand("extension.manimExit", exitScene),
		vscode.commands.registerCommand("extension.manimStopRendering", stopRendering),
		vscode.commands.registerCommand("extension.manimRender", renderScene),
		vscode.languages.registerCodeLensProvider({ language: "python" }, lenses),
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration("manimHelper.codeLens")) {
				lenses.refresh();
			}
			if (e.affectsConfiguration("manimHelper")) {
				refreshIndicators();
			}
		}),
		vscode.window.onDidCloseTerminal(t => {
			if (session?.terminal === t) {
				endSession();
			}
		}),
		{ dispose: () => fs.rmSync(dir, { recursive: true, force: true }) },
	);
}

export function deactivate() { }
