# OmniForge RE — Claude artifact

`index.html` is the single page published at https://claude.ai/artifact/941GrpnzFewmWMY3kcxkuV
(capabilities: `sample` with images, `downloads`).

The Run tab loads self-hosted runtimes published next to the page under `rt/` (artifacts cannot reach other hosts).
They are not committed here (≈14 MB); fetch them from npm:

| Published path | Source |
| --- | --- |
| `rt/pyodide/{pyodide.mjs,pyodide.asm.mjs,pyodide.asm.wasm,pyodide-lock.json}` | `pyodide@314.0.8` (MPL-2.0) |
| `rt/pyodide/python_stdlib.zip.wasm` | `pyodide@314.0.8` `python_stdlib.zip`, bytes unchanged, renamed so the artifact host serves it |
| `rt/sql-wasm.js`, `rt/sql-wasm.wasm` | `sql.js` `dist/` (MIT) |
| `rt/sucrase.min.js` | `sucrase` browser bundle (MIT) |

Checked in the artifact viewer: Python (stdlib, `input()`), JavaScript, TypeScript and SQLite all run and print their output.
