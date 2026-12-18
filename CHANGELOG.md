# Change Log

## 0.1.1

- README: states that only ManimGL is supported and drops setup-specific notes.

## 0.1.0

Catches up with 3b1b's current Sublime plugin and ManimGL.

- Run Scene sends `reload(line)` to an open session of the same scene instead of restarting it. On the `class` line, it plays the whole scene.
- New: Render Scene (`-w --prerun`, configurable), Reload Scene, CodeLens Run/Render, a status bar item for the session.
- New: during a session, a margin bar shows which lines the checkpoint paste will send, and ↺ marks checkpoints ManimGL has saved (pasting one again rewinds the scene).
- New: when a pasted block raises an error, a notification shows it (read from the terminal via shell integration). For a `NameError`, it names checkpoints above that haven't run and offers to rerun the scene up to the block.
- `checkpoint_paste` echoes the block's comment and line count, sends single lines directly, and adds `progress_bar=False` when recording, as upstream does.
- Code reaches `checkpoint_paste` through a temp file by default (`manimHelper.pasteVia`). This fixes Remote-WSL/SSH, where VS Code's clipboard is not the one ManimGL reads.
- Uses the file's absolute path, so scenes in subfolders work. One terminal is reused instead of a new `manimgl` terminal each run.
- Focus stays in the editor after each command.
- Only top-level classes count as scenes. Classes with several base classes work, and nested classes are ignored.
- Exit sends Ctrl+C then `quit`, and keeps the terminal.
- `.venv/bin/manimgl` is found automatically, and beats a `manimglPath` from User settings. A configured path that doesn't exist on this machine (e.g. synced from Linux to Windows) is ignored with a warning. PowerShell gets `&` before a quoted executable.
- Commands are grouped under **Manim:** in the Command Palette.
- New keybinding: `Ctrl+Shift+Alt+R` = `checkpoint_paste(skip=True)`. The record paste has no default key. Existing keybindings are unchanged.
- Tooling: esbuild instead of webpack, TypeScript 6, ESLint 10 flat config, unit tests with `node --test`, and `sample/` (a uv project) for F5 debugging.

## 0.0.3

- Changed default run keybinding to Ctrl+Alt+R.
- Changed default exit keybinding to Ctrl+Alt+E.
- Removed keybindings for the broken commands.
- Extension settings.
