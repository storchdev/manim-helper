import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
	checkpointCommand,
	checkpointKey,
	CheckpointMirror,
	ExceptionScanner,
	unrunCheckpoints,
	chooseExecutable,
	findAllClasses,
	findCheckpointStart,
	findSceneClass,
	isCheckpointComment,
	pastePatchLine,
	runCommand,
	shellQuote,
} from "../manim";

const FILE = `from manimlib import *

class Helper:
    pass

class First(InteractiveScene):
    def construct(self):
        # Make a square
        sq = Square()
        self.play(ShowCreation(sq))

        # Turn it into a circle
        self.play(sq.animate.set_color(RED))
        # x = 1
        self.wait()


class Second(Scene, SomeMixin):
    class Inner:
        pass

    def construct(self):
        self.wait()
`.split("\n");

const at = (s: string) => FILE.findIndex(l => l.includes(s));

describe("findSceneClass", () => {
	it("finds the enclosing top-level class", () => {
		assert.deepEqual(findSceneClass(FILE, at("ShowCreation")), { name: "First", line: at("class First") });
	});
	it("accepts the class line itself", () => {
		assert.equal(findSceneClass(FILE, at("class First"))?.name, "First");
	});
	it("handles several base classes and skips nested classes", () => {
		assert.equal(findSceneClass(FILE, FILE.length - 2)?.name, "Second");
		assert.equal(findSceneClass(FILE, at("class Inner") + 1)?.name, "Second");
	});
	it("returns null above any class", () => {
		assert.equal(findSceneClass(FILE, 0), null);
	});
	it("tolerates a cursor past the end", () => {
		assert.equal(findSceneClass(FILE, 10_000)?.name, "Second");
	});
});

describe("findAllClasses", () => {
	it("lists top-level classes only", () => {
		assert.deepEqual(findAllClasses(FILE).map(c => c.name), ["Helper", "First", "Second"]);
	});
});

describe("checkpoints", () => {
	it("matches comments with and without a space", () => {
		assert.ok(isCheckpointComment("    # -- go", "--"));
		assert.ok(isCheckpointComment("#--go", "--"));
		assert.ok(!isCheckpointComment("# go", "--"));
		assert.ok(isCheckpointComment("# anything", ""));
		assert.ok(!isCheckpointComment("x = 1  # trailing", ""));
	});
	it("finds the closest comment above the cursor", () => {
		assert.equal(findCheckpointStart(FILE, at("self.wait()"), ""), at("# x = 1"));
		assert.equal(findCheckpointStart(FILE, at("sq.animate"), ""), at("# Turn it"));
	});
	it("honours the prefix", () => {
		const lines = ["class A(Scene):", "    # -- start", "    a = 1", "    # b = 2", "    c = 3"];
		assert.equal(findCheckpointStart(lines, 4, "--"), 1);
		assert.equal(findCheckpointStart(lines, 4, ""), 3);
	});
	it("does not cross into the previous class", () => {
		assert.equal(findCheckpointStart(FILE, at("class Second") + 4, ""), null);
	});
});

describe("checkpointCommand", () => {
	it("wraps a commented block", () => {
		const code = "        # Turn it into a circle\n        self.play(x)\n";
		assert.deepEqual(checkpointCommand(code), {
			command: "checkpoint_paste() # Turn it into a circle (2 lines)",
			direct: false,
		});
	});
	it("sends a single uncommented line directly", () => {
		assert.deepEqual(checkpointCommand("    self.wait()  "), { command: "self.wait()", direct: true });
	});
	it("passes skip and record flags", () => {
		assert.equal(checkpointCommand("a\nb", { skip: true }).command, "checkpoint_paste(skip=True) # (2 lines)");
		assert.equal(checkpointCommand("a", { record: true }).command,
			"checkpoint_paste(record=True, progress_bar=False) # (1 line)");
	});
	it("handles CRLF", () => {
		assert.equal(checkpointCommand("# c\r\nx\r\n").command, "checkpoint_paste() # c (2 lines)");
	});
});

describe("runCommand", () => {
	it("builds an embed command", () => {
		assert.equal(
			runCommand({ executable: "manimgl", file: "/a/b.py", scene: "S", embedLine: 12, windows: false }),
			"manimgl /a/b.py S -se 12");
	});
	it("runs the whole scene with extra args", () => {
		assert.equal(
			runCommand({ executable: "uv run manimgl", file: "/a/my file.py", scene: "S", embedLine: null, extraArgs: ["-w", "--prerun"], windows: false }),
			"uv run manimgl '/a/my file.py' S -w --prerun");
	});
	it("uses PowerShell's call operator for a quoted executable", () => {
		const o = { file: String.raw`C:\s.py`, scene: "S", embedLine: 3, windows: true, powershell: true };
		assert.equal(runCommand({ ...o, executable: String.raw`"C:\Users\A B\.venv\Scripts\manimgl.exe"` }),
			String.raw`& "C:\Users\A B\.venv\Scripts\manimgl.exe" C:\s.py S -se 3`);
		assert.equal(runCommand({ ...o, executable: "uv run manimgl" }), String.raw`uv run manimgl C:\s.py S -se 3`);
	});
	it("quotes for each shell", () => {
		assert.equal(shellQuote("it's", false), `'it'\\''s'`);
		assert.equal(shellQuote(String.raw`C:\My Videos\a.py`, true), String.raw`"C:\My Videos\a.py"`);
		assert.equal(shellQuote(String.raw`C:\v\a.py`, true), String.raw`C:\v\a.py`);
	});
});

describe("pastePatchLine", () => {
	it("produces a Python string literal for the path", () => {
		assert.equal(pastePatchLine(String.raw`C:\t\x.py`),
			String.raw`__import__("pyperclip").paste = lambda: open("C:\\t\\x.py", encoding="utf-8").read()`);
	});
});

describe("chooseExecutable", () => {
	const winVenv = String.raw`C:\Users\hudson\manim-play\.venv\Scripts\manimgl.exe`;
	const base = {
		venvCandidates: [winVenv],
		windows: true,
		isAbsolute: (p: string) => /^([A-Za-z]:)?[\\/]/.test(p),
	};
	const on = (...files: string[]) => (p: string) => files.includes(p);

	it("ignores a synced Linux path that does not exist on Windows", () => {
		const linux = "/home/hudson/dev/personal/manim/hillcipher/.venv/bin/manimgl";
		assert.deepEqual(
			chooseExecutable({ ...base, configured: linux, scope: "user", exists: on(winVenv) }),
			{ command: winVenv, staleConfigured: linux });
		assert.deepEqual(
			chooseExecutable({ ...base, configured: linux, scope: "user", exists: on() }),
			{ command: "manimgl", staleConfigured: linux });
	});
	it("lets the project's .venv beat a user-level path", () => {
		const other = String.raw`C:\other\.venv\Scripts\manimgl.exe`;
		assert.equal(chooseExecutable({ ...base, configured: other, scope: "user", exists: on(winVenv, other) }).command, winVenv);
		assert.equal(chooseExecutable({ ...base, configured: other, scope: "user", exists: on(other) }).command, other);
	});
	it("respects workspace settings and commands verbatim", () => {
		const other = String.raw`C:\other\.venv\Scripts\manimgl.exe`;
		assert.equal(chooseExecutable({ ...base, configured: other, scope: "workspace", exists: on(winVenv, other) }).command, other);
		assert.equal(chooseExecutable({ ...base, configured: "uv run manimgl", scope: "workspace", exists: on(winVenv) }).command, "uv run manimgl");
	});
	it("quotes an existing path with spaces", () => {
		const spaced = String.raw`C:\My Tools\manimgl.exe`;
		assert.equal(chooseExecutable({ ...base, venvCandidates: [], configured: spaced, scope: "user", exists: on(spaced) }).command, `"${spaced}"`);
	});
	it("falls back to the .venv, then PATH", () => {
		assert.equal(chooseExecutable({ ...base, configured: "manimgl", scope: "user", exists: on(winVenv) }).command, winVenv);
		assert.equal(chooseExecutable({ ...base, configured: "", scope: "default", exists: on() }).command, "manimgl");
	});
});

describe("checkpoint mirror", () => {
	it("checkpointKey takes a leading comment line", () => {
		assert.equal(checkpointKey("    # Make a square\n    sq = Square()"), "# Make a square");
		assert.equal(checkpointKey("sq = Square()\n# later"), "");
	});

	it("CheckpointMirror follows ManimGL's save and revert", () => {
		const m = new CheckpointMirror();
		m.paste("# a\nx");
		m.paste("# b\ny");
		m.paste("# c\nz");
		m.paste("no comment");
		assert.deepEqual(m.saved, ["# a", "# b", "# c"]);
		m.paste("# b\ny2");
		assert.deepEqual(m.saved, ["# a", "# b"]);
		assert.ok(m.has("# a") && !m.has("# c"));
		m.clear();
		assert.deepEqual(m.saved, []);
	});
});

describe("error reporting", () => {
	it("ExceptionScanner finds the final exception line through ANSI and chunking", () => {
		const sc = new ExceptionScanner();
		assert.deepEqual(sc.feed("\x1b[31m---------\x1b[0m\r\n\x1b[31mNameError\x1b[0m      Traceback (most recent call last)\r\n"), []);
		assert.deepEqual(sc.feed("----> 1 square.animate\r\n\x1b[31mNameErr"), []);
		assert.deepEqual(sc.feed("or\x1b[0m: name 'square' is not defined\r\n"), [
			{ type: "NameError", message: "name 'square' is not defined" },
		]);
	});

	it("ExceptionScanner treats ConPTY cursor moves as line breaks", () => {
		const sc = new ExceptionScanner();
		assert.deepEqual(sc.feed("In [3]: x\x1b[5;1HZeroDivisionError: division by zero\x1b[6;1H"), [
			{ type: "ZeroDivisionError", message: "division by zero" },
		]);
		assert.deepEqual(sc.feed("print('ValueError: not at line start')\n    KeyError: indented\n"), []);
	});

	it("unrunCheckpoints lists skipped blocks between the embed line and the block", () => {
		const lines = [
			"class A(Scene):",
			"    def construct(self):",
			"        # Make a square",
			"        sq = Square()",
			"        # Turn it into a circle",
			"        self.play(Transform(sq, Circle()))",
			"        # Label it",
			"        self.add(Text('x'))",
		];
		const none = () => false;
		assert.deepEqual(unrunCheckpoints(lines, 2, 6, "", none), ["# Make a square", "# Turn it into a circle"]);
		assert.deepEqual(unrunCheckpoints(lines, 3, 6, "", none), ["# Turn it into a circle"]);
		assert.deepEqual(unrunCheckpoints(lines, 2, 6, "", k => k === "# Turn it into a circle"), ["# Make a square"]);
		assert.deepEqual(unrunCheckpoints(lines, 2, 6, "#", none), []);
		assert.deepEqual(unrunCheckpoints(lines, -1, 6, "", none), ["# Make a square", "# Turn it into a circle"]);
	});
});
