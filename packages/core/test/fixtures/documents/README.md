# Document fixtures

Made for these tests; no third-party text. `python3 make.py` rebuilds them (LibreOffice, reportlab, pypdf, Pillow,
python-pptx and openpyxl; dates and ids inside the files change on every run).

| File | Made with | Text it was made from |
| --- | --- | --- |
| `spec.pdf` | reportlab: headings, lists, table, link, bookmarks, running header and page number | `spec.json` |
| `columns.pdf` | reportlab: title above two columns | `columns.txt` |
| `languages.pdf` | LibreOffice: ligatures, Greek, Cyrillic, Japanese, bordered table | `languages.html` |
| `brief.pdf`, `.docx`, `.odt`, `.rtf` | LibreOffice | `brief.html` |
| `scan.pdf` | reportlab: one picture, no text layer | |
| `encrypted-*.pdf` | pypdf, EMPTY user password | in `make.py` |
| `locked.pdf` | pypdf, needs the password `secret` | in `make.py` |
| `deck.pptx`, `rules.xlsx` | python-pptx, openpyxl | in `make.py` |
