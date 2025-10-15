import { skip } from 'node:test';
import * as vscode from 'vscode';


function getCurrentClassName(): String | null {
	// Get the active text editor
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		vscode.window.showInformationMessage('No editor is active.');
		return null;
	}

	// Get the document and the cursor position
	const document = editor.document;
	const cursorPosition = editor.selection.active;

	// Get all lines of the document
	const lines = document.getText().split('\n');

	let currentClassName = null;

	// Loop through the lines before the cursor
	for (let i = cursorPosition.line; i >= 0; i--) {
		const line = lines[i].trim();

		// Check if the line contains a class definition
		const classMatch = line.match(/^\s*class\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(\([a-zA-Z_][a-zA-Z0-9_]*\))?\s*:/);
		if (classMatch) {
			currentClassName = classMatch[1];
			break;
		}
	}

	return currentClassName;
}

function findTerminalAndPaste(editor: vscode.TextEditor, text: string): vscode.Terminal | null {

	// Find the terminal named "manimgl"
	const manimglTerminal = vscode.window.terminals.find(t => t.name === 'manimgl');

	// If the terminal exists, send "checkpoint_paste()" to it
	if (!manimglTerminal) {
		vscode.window.showErrorMessage('Terminal "manimgl" not found');
		return null;
	}

	editor.document.save();

	manimglTerminal.show();  // Brings the terminal to the front if needed

	manimglTerminal.sendText(text);
	// Refocus the editor after the command is sent
	// Add a delay so it will actually work
	setTimeout(() => {
		vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
	}, 100);
	return manimglTerminal;
}

function getCodeFromLastComment(editor: vscode.TextEditor): string | null {
	// Copy all code from the last comment to current line to clipboard including the last comment
	const document = editor.document;
	const cursorPosition = editor.selection.active;
	const lines = document.getText().split('\n');

	let code = "";
	let foundLastComment = false;
	let commentLine = 0;

	const config = vscode.workspace.getConfiguration("manimHelper");
	const checkpointPrefix = config.get<string>("checkpointCommentPrefix");

	for (let i = cursorPosition.line; i >= 0; i--) {
		const line = lines[i].trim();
		if (line.startsWith("#"+checkpointPrefix) || line.startsWith("# "+checkpointPrefix)) {
			foundLastComment = true;
			commentLine = i;
			break;
		}
	}

	if (!foundLastComment) {
		vscode.window.showErrorMessage("No comment found");
		return null;
	}

	for (let i = commentLine; i <= cursorPosition.line; i++) {
		const line = lines[i];
		code += line + "\n";
	}

	return code;
}


function pasteToTerminal(text: string): vscode.Terminal | null {

	// Get the currently highlighted text
	const editor = vscode.window.activeTextEditor;

	if (!editor) { return null; }

	if (text.startsWith("checkpoint_paste")) {
		const selection = editor.selection;
		let selectedText: string | null = editor.document.getText(selection);

		// If nothing was selcted 
		if (selectedText === "") {
			selectedText = getCodeFromLastComment(editor);
			if (!selectedText) {
				return null;
			}
		}

		// Copy the highlighted text to the clipboard
		vscode.env.clipboard.writeText(selectedText);
	}
	return findTerminalAndPaste(editor, text);
}

function checkpointPaste(skip: boolean = false, record: boolean = false) {
	let args: string[] = [];
	if (skip) {
		args.push("skip=True");
	}
	if (record) {
		args.push("record=True");
	}
	let argString: string = args.join(', ');

	pasteToTerminal(`checkpoint_paste(${argString})`);
}


export function activate(context: vscode.ExtensionContext) {

	// Register the command
	let runSceneCommand = vscode.commands.registerCommand('extension.manimRunScene', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) { return; }

		const position = editor.selection.active;
		const lineNumber = position.line + 1; // Add 1 to make it 1-based

		// Get the file name (with full path)
		const filePath = editor.document.fileName;

		// Extract the base file name (without the extension)
		const fileNameWithExtension = filePath.split('\\').pop()?.split('/').pop(); // Get the file name from the full path
		const baseFileName = fileNameWithExtension?.replace(/\.[^/.]+$/, ""); // Remove the extension

		if (!baseFileName) {
			vscode.window.showErrorMessage("No base file.");
			return;
		}

		const sceneName = getCurrentClassName();
		if (!sceneName) {
			vscode.window.showErrorMessage("Not in a class");
			return;
		}

		vscode.window.createTerminal('manimgl');

		const config = vscode.workspace.getConfiguration("manimHelper");
		const manimglPath = config.get<string>("manimglPath");

		pasteToTerminal(`${manimglPath} ${fileNameWithExtension} ${sceneName} -se ${lineNumber}`);
		// terminal.sendText(`manimgl ${fileNameWithExtension} ${sceneName} -se ${lineNumber}`);

	});

	let checkpointPasteCommand = vscode.commands.registerCommand('extension.manimCheckpointPaste', () => {
		checkpointPaste();
	});

	let recordedCheckpointPasteCommand = vscode.commands.registerCommand('extension.manimRecordedCheckpointPaste', () => {
		checkpointPaste(false, true);
	});

	let skippedCheckpointPasteCommand = vscode.commands.registerCommand('extension.manimSkippedCheckpointPaste', () => {
		checkpointPaste(true, false);
	});

	let exitCommand = vscode.commands.registerCommand('extension.manimExit', () => {
		const terminal = pasteToTerminal("exit()");
		terminal?.dispose();
	});

	let stopRenderingCommand = vscode.commands.registerCommand('extension.manimStopRendering', () => {
		pasteToTerminal("\x03");
	});

	context.subscriptions.push(
		runSceneCommand,
		checkpointPasteCommand,
		recordedCheckpointPasteCommand,
		skippedCheckpointPasteCommand,
		exitCommand,
		stopRenderingCommand
	);

}


export function deactivate() { }
