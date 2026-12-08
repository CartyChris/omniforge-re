#!/usr/bin/env bash
# Rebuilds apps/web/public/linux/bzImage for the in-browser Linux sandbox (one file: kernel + embedded initramfs).
#
#   kernel : Ubuntu's linux-source-6.8.0 (apt), `make ARCH=i386 tinyconfig` + scripts/linux-image/kernel.config
#   rootfs : the Buildroot (BusyBox 1.21, Lua, vi …) root filesystem from the original v86 linux.iso (ROOT.BIN, ext2),
#            unpacked into an initramfs plus scripts/linux-image/overlay (init, network + 9p setup, PATH).
#
# Needs: gcc (with -m32 support), make, flex, bison, bc, perl, cpio, xorriso, debugfs (e2fsprogs); run as root (device nodes).
# Usage: scripts/linux-image/build.sh <work dir> <original linux.iso (sha256 b311d065…)>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../.." && pwd)"
WORK="$(mkdir -p "${1:?work dir}" && cd "$1" && pwd)"; ISO="$(realpath "${2:?original linux.iso}")"
OUT="$REPO/apps/web/public/linux"
cd "$WORK"

# 1. root filesystem -> uncompressed cpio (the kernel build compresses and embeds it)
rm -rf iso rootfs; mkdir iso rootfs
xorriso -osirrox on -indev "$ISO" -extract / iso >/dev/null 2>&1
debugfs -R "rdump / rootfs" iso/ROOT.BIN >/dev/null 2>&1
rm -rf rootfs/lost+found
cp -a "$HERE/overlay/." rootfs/
chmod 755 rootfs/init rootfs/etc/init.d/*
mkdir -p rootfs/mnt/host rootfs/dev rootfs/root/work rootfs/usr/local/bin
rm -f rootfs/dev/console rootfs/dev/null; mknod -m 600 rootfs/dev/console c 5 1; mknod -m 666 rootfs/dev/null c 1 3
( cd rootfs && find . | LC_ALL=C sort | cpio -o -H newc --owner=0:0 2>/dev/null ) > rootfs.cpio

# 2. kernel
if [ ! -d linux-source-6.8.0 ]; then tar xjf /usr/src/linux-source-6.8.0/linux-source-6.8.0.tar.bz2; fi
cd linux-source-6.8.0
make ARCH=i386 tinyconfig >/dev/null
sed "s#__ROOTFS_CPIO__#$WORK/rootfs.cpio#" "$HERE/kernel.config" > "$WORK/fragment.config"
scripts/kconfig/merge_config.sh -m -O . .config "$WORK/fragment.config" >/dev/null
make ARCH=i386 olddefconfig >/dev/null
for opt in PCI NE2K_PCI VIRTIO_NET NET_9P_VIRTIO 9P_FS SERIAL_8250_CONSOLE BLK_DEV_INITRD DEVTMPFS PACKET COMPAT_32BIT_TIME; do
  grep -q "^CONFIG_$opt=y" .config || { echo "missing CONFIG_$opt" >&2; exit 1; }
done
make ARCH=i386 -j"$(nproc)" bzImage >/dev/null
cp arch/x86/boot/bzImage "$OUT/bzImage"
grep -v '^CONFIG_INITRAMFS_SOURCE=' .config > "$HERE/kernel.full.config"
ls -la "$OUT/bzImage"; sha256sum "$OUT/bzImage"
