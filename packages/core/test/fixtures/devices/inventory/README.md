# Inventory fixtures

- `types.plist`, `ioreg-usb.plist`, `plist-expected.json`: written and decoded by Python's plistlib (`scripts/devices/plist_fixture.py`) — the independent reference for the plist reader. The ioreg tree uses IOKit's property names; it is constructed, not captured from a Mac.
- `spusb-host-macos26.json`: macOS 26 `SPUSBHostDataType` shape with the key names reported by three independent projects that hit the change (USBDeviceKeyVendorID, USBDeviceKeyProductID, USBDeviceKeySerialNumber, USBKeyLocationID; "Not Provided" for absent serials). Constructed, not captured.
- `spusb-legacy.json`: macOS ≤15 `SPUSBDataType` shape (vendor_id "0x046d  (Logitech Inc.)" or "apple_vendor_id", location_id "0x… / n"), as parsed by the cyme project. Constructed.
- The remaining files reproduce the documented output formats of `system_profiler`, Linux sysfs, `lsblk -J`, `adb devices -l`, `ideviceinfo`, and `gphoto2 --auto-detect`. All serials/addresses are made up.
- `win-pnp.json`: constructed to the shape `Get-PnpDevice -PresentOnly | Select-Object … | ConvertTo-Json` prints (instance-id formats from Microsoft's device-instance-id docs); not captured from a PC.
- `lsblk-util-linux-2.39-vm.json` is recorded: real `lsblk -J -o NAME,TRAN,VENDOR,MODEL,SIZE,RM,MOUNTPOINTS,LABEL` output from util-linux 2.39.3 on a Linux VM (virtio disks and zram, no USB). Only the mount paths were renamed; the JSON is otherwise as printed, including `tran: null` and hex vendor ids.
