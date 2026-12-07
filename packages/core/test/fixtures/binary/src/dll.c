/* OmniForge Binary Lab test fixture (written for this repository; public domain / CC0). A 32-bit (PE32) DLL with exports. */
__declspec(dllexport) int answer(void) { return 42; }
__declspec(dllexport) int add(int a, int b) { return a + b; }
int __stdcall DllMain(void *h, unsigned reason, void *reserved) { (void)h; (void)reserved; return reason != 99; }
