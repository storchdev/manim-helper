# manim helper

3Blue1Brown's interactive [ManimGL](https://github.com/3b1b/manim) workflow in VS Code: the same commands as Grant Sanderson's [Sublime plugin](https://github.com/3b1b/videos/tree/master/sublime_custom_commands), plus a few extras.

## Usage

| Keys | Command |
| --- | --- |
| `Ctrl+Alt+R` | **Run scene at cursor.** Starts `manimgl file.py Scene -se <line>` and drops you into IPython at that line. If a session for this scene is already open, it sends `reload(<line>)` instead, so the window stays open. On the `class` line itself it plays the whole scene. |
| `Alt+R` | **`checkpoint_paste()`**: runs the selection, or the block from the nearest comment above the cursor down to the cursor. |
| `Ctrl+Shift+Alt+R` | `checkpoint_paste(skip=True)`: runs the block without animating. |
| (unbound) | `checkpoint_paste(record=True)`: renders the block's animations to file. |
| `Alt+X` | Interrupt (Ctrl+C in IPython). |
| `Ctrl+Alt+E` | Exit the session. |
| (unbound) | **Render scene**: `manimgl file.py Scene -w --prerun` in a separate terminal (also available from the CodeLens). |
| (unbound) | Reload scene at cursor (Run already does this when a session is open). |

On macOS, Ctrl and Alt are the Ctrl and Option keys. The keys apply only while typing in a Python file. In Python files, `Alt+R` replaces VS Code's regex toggle in the Find widget.

**Tiling window managers** (GlazeWM, and i3/sway with Alt as the modifier) take `Alt+R` for resize mode before VS Code sees it. In that case, rebind the paste in `keybindings.json`, for example to `Shift+Enter`, Jupyter's "run cell" key:

```jsonc
{ "key": "shift+enter", "command": "extension.manimCheckpointPaste", "when": "editorTextFocus && editorLangId == 'python'" },
{ "key": "ctrl+shift+enter", "command": "extension.manimSkippedCheckpointPaste", "when": "editorTextFocus && editorLangId == 'python'" },
{ "key": "alt+r", "command": "-extension.manimCheckpointPaste" },
```

Your own bindings take precedence over the Python extension's `Shift+Enter` (*Run Selection in Python Terminal*) and VS Code's `Ctrl+Shift+Enter` (*Insert Line Above*).

To use 3b1b's own Sublime keys on a Mac, add these to `keybindings.json`:

```jsonc
{ "key": "shift+cmd+r", "command": "extension.manimRunScene", "when": "editorTextFocus && editorLangId == 'python'" },
{ "key": "cmd+r", "command": "extension.manimCheckpointPaste", "when": "editorTextFocus && editorLangId == 'python'" },
{ "key": "cmd+alt+r", "command": "extension.manimRecordedCheckpointPaste", "when": "editorTextFocus && editorLangId == 'python'" },
{ "key": "cmd+ctrl+r", "command": "extension.manimSkippedCheckpointPaste", "when": "editorTextFocus && editorLangId == 'python'" },
{ "key": "cmd+e", "command": "extension.manimExit", "when": "editorTextFocus && editorLangId == 'python'" },
```

(`cmd+e` replaces VS Code's *Find With Selection*, and `cmd+alt+r` replaces the Find widget's regex toggle.)

Every command is in the Command Palette under **Manim:**. To rebind any of them, open *Keyboard Shortcuts* and search `Manim`.

**CodeLens:** files that import `manimlib` or `manim_imports_ext` get **▶ Run** and **● Render** above each top-level class. The status bar shows the open session's scene; click it to exit.

### How checkpoints work

When nothing is selected, `Alt+R` takes the code from the nearest comment above the cursor down to the cursor. It doesn't look past the scene's `class` line. ManimGL uses that first comment as the checkpoint key. The first time it sees a comment, it saves the scene state. Each later run of a block with the same comment first restores that state. Edit the block and press `Alt+R` again to retry it from the same starting point.

A selected single line that isn't a comment is typed into IPython as-is, the same as in Sublime.

## Setup

Use ManimGL (3b1b's), not Manim Community. With [uv](https://docs.astral.sh/uv/):

```sh
uv venv && uv pip install "manimgl @ git+https://github.com/3b1b/manim"
```

If `.venv/bin/manimgl` (Windows: `.venv\Scripts\manimgl.exe`) exists next to the file or in the workspace folder, the extension uses it on its own. Otherwise set `manimHelper.manimglPath`, for example to `uv run manimgl`.

> **ManimGL in late 2026:** the PyPI release (1.7.2) imports `pkg_resources`, which current setuptools no longer ships, so install from git. `main` moved from OpenGL to **wgpu** in August 2026, and it imports `av` (and before the port, `trimesh`/`pywavefront`) without declaring them; if you hit `ModuleNotFoundError`, `uv pip install -r` the repo's `requirements.txt`. Under WSLg the wgpu build can fail with `Surface does not support the adapter's queue family`; the last OpenGL commit, `053c339`, works there.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `manimHelper.manimglPath` | `manimgl` | Command used verbatim (`uv run manimgl`, an absolute path, ...). A project `.venv` beats a value from *User* settings (set it per workspace to override that), and a path that doesn't exist on this machine, such as one synced from another OS, is ignored with a warning. |
| `manimHelper.checkpointCommentPrefix` | `""` | Only comments starting with this mark checkpoints. Set it to e.g. `--` and write `# -- fade in` so that commented-out code is never treated as a checkpoint. |
| `manimHelper.reloadOnRun` | `true` | Run Scene sends `reload(line)` to an open session of the same scene. |
| `manimHelper.pasteVia` | `file` | `file`: the code goes through a temp file. This works over Remote-WSL/SSH and doesn't touch your clipboard; the first paste in a session sends one setup line that redirects ManimGL's `pyperclip.paste()` to the temp file. `clipboard`: the code goes through the clipboard, like Sublime does. |
| `manimHelper.terminalCwd` | `workspaceFolder` | Where the terminal starts. ManimGL reads `custom_config.yml` from there. |
| `manimHelper.renderArgs` | `["-w", "--prerun"]` | Flags added by Render Scene. |
| `manimHelper.codeLens` | `true` | Show Run and Render above scene classes. |
| `manimHelper.blockIndicators` | `true` | During a session, mark the lines the paste would send in the margin, and show ↺ after checkpoints that have a saved state. |

## Known issues

- The extension can only tell when manimgl exits if VS Code [terminal shell integration](https://code.visualstudio.com/docs/terminal/shell-integration) is active, which is the default for bash, zsh, fish and pwsh. Without it, Run Scene always restarts instead of reloading.
- `reload()` keeps the scene that was launched. Run Scene in a *different* class therefore quits and starts a new session.

## Other engines

This extension targets ManimGL. For reference:

- **Manim Community** (`manim`, v0.22) has no `-se <line>` or `checkpoint_paste`. Its closest equivalent is calling `self.interactive_embed()` in your scene and running with `--renderer=opengl`. An IPython shell opens with `play`/`add`/`rerun`, but without checkpoints.
- **ManimGX** (Rust + wgpu, Manim CE's API) works by saving and watching rather than through a REPL. `manimgx preview scene.py` replays the scene in a window on every save, `manimgx render` writes an MP4, and `manimgx inspect` writes storyboards.
