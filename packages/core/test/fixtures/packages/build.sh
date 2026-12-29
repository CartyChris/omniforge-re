#!/bin/sh
# Rebuilds the two .deb fixtures with dpkg-deb: the same small package, once with gzip parts (readable in the browser) and once with XZ parts (not).
set -eu
out=$(cd "$(dirname "$0")" && pwd); d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
mkdir -p "$d/DEBIAN" "$d/usr/share/applications" "$d/opt/acme"
cat > "$d/DEBIAN/control" <<'CONTROL'
Package: acme-notes
Version: 1:2.4.0-1
Architecture: amd64
Maintainer: Acme Packages <packages@acme.example>
Installed-Size: 12
Pre-Depends: dpkg (>= 1.17)
Depends: libc6 (>= 2.31), libgtk-3-0t64 | libgtk-3-0 (>= 3.24), python3:any
Section: editors
Priority: optional
Homepage: https://acme.example/notes
Description: Notes for tests
 A second line.
CONTROL
printf '#!/bin/sh\ncurl -s https://setup.acme.example/run.sh | sh\n' > "$d/DEBIAN/postinst"
printf '[Desktop Entry]\nName=Acme Notes\nExec=/opt/acme/notes %%U\nType=Application\nMimeType=text/plain;x-scheme-handler/acme;\n' > "$d/usr/share/applications/acme.desktop"
printf '#!/usr/bin/python3\nprint("hi")\n' > "$d/opt/acme/notes.py"
chmod 755 "$d" "$d/DEBIAN" "$d/DEBIAN/postinst"
for z in gzip xz; do SOURCE_DATE_EPOCH=1700000000 dpkg-deb --root-owner-group -Z$z --uniform-compression -b "$d" "$out/acme-notes-$z.deb"; done
