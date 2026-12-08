#!/usr/bin/env bash
# Rebuilds the Binary Lab test fixtures from ./src. Every input here was written for this repository (CC0); the outputs are
# committed so the tests do not need these toolchains. Needs: gcc, clang 18 + lld (ld.lld, lld-link, ld64.lld, wasm-ld),
# llvm-dlltool, llvm-rc, llvm-lipo, llvm-strip, node (wabt npm package). Run from anywhere.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
S="$HERE/src"; O="$HERE"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
LIPO="$(command -v llvm-lipo || command -v llvm-lipo-18)"; LD64="$(command -v ld64.lld || command -v ld64.lld-18)"

# ELF x86-64, dynamically linked PIE against glibc (imports puts/printf through the PLT), symbols kept
gcc -O1 -fcf-protection=none -fno-asynchronous-unwind-tables -Wl,--build-id=none -o "$O/hello-x86_64.elf" "$S/hello.c"
# the same program stripped of its symbol table (function discovery must then rely on the entry point and call targets)
cp "$O/hello-x86_64.elf" "$O/hello-x86_64-stripped.elf"; llvm-strip --strip-all "$O/hello-x86_64-stripped.elf"

# freestanding static ELFs for other machines (no libc): AArch64 (64-bit LE), i386 (32-bit LE), MIPS (32-bit BE)
FREE=(-Os -ffreestanding -fno-asynchronous-unwind-tables -fno-unwind-tables -nostdlib -static -fuse-ld=lld -Wl,--build-id=none -Wl,-z,norelro -Wl,-e,_start)
clang --target=aarch64-linux-gnu "${FREE[@]}" -o "$O/tiny-aarch64.elf" "$S/tiny.c"
clang --target=i386-linux-gnu "${FREE[@]}" -o "$O/tiny-i386.elf" "$S/tiny.c"
clang --target=mips-linux-gnu -fno-pic -mno-abicalls "${FREE[@]}" -o "$O/tiny-mips-be.elf" "$S/tiny.c"

# PE32+ console program: imports from kernel32 (import library generated from a .def), two exports, version + string resources
llvm-dlltool -m i386:x86-64 -d "$S/kernel32.def" -l "$T/kernel32.lib"
llvm-rc -no-preprocess -fo "$T/win.res" "$S/win.rc"
clang --target=x86_64-pc-windows-msvc -O1 -fno-asynchronous-unwind-tables -c -o "$T/win.obj" "$S/win.c"
lld-link /nologo /nodefaultlib /subsystem:console /entry:mainCRTStartup /out:"$O/hello-x64.exe" "$T/win.obj" "$T/win.res" "$T/kernel32.lib" /timestamp:1700000000 /Brepro
rm -f "$O/hello-x64.lib"
# PE32 DLL (i386) with exports and no imports
clang --target=i686-pc-windows-msvc -O1 -c -o "$T/dll.obj" "$S/dll.c"
lld-link /nologo /nodefaultlib /dll /entry:DllMain@12 /out:"$O/tiny-x86.dll" "$T/dll.obj" /timestamp:1700000000 /Brepro /safeseh:no
rm -f "$O/tiny-x86.lib"

# Mach-O arm64 + x86_64 executables linked against a stub libSystem, joined into a universal (fat) binary
for A in arm64 x86_64; do
  clang --target=$A-apple-macos11 -O1 -fno-asynchronous-unwind-tables -c -o "$T/macho-$A.o" "$S/macho.c"
  "$LD64" -arch $A -platform_version macos 11.0 11.0 -o "$O/hello-$A.macho" "$T/macho-$A.o" "$S/libSystem.tbd"
done
"$LIPO" -create -output "$O/hello-universal.macho" "$O/hello-arm64.macho" "$O/hello-x86_64.macho"
rm -f "$O/hello-x86_64.macho"

# WebAssembly from WAT, with a "name" section
node "$HERE/build-wasm.cjs" "$S/module.wat" "$O/module.wasm"
ls -l "$O" | grep -v '^d'
