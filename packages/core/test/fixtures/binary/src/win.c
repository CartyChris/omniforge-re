/* OmniForge Binary Lab test fixture (written for this repository; public domain / CC0). A tiny Windows program built with
 * clang + lld-link and NO Windows SDK: the kernel32 import library comes from kernel32.def via llvm-dlltool. */
typedef void *HANDLE;
typedef unsigned long DWORD;
__declspec(dllimport) HANDLE __stdcall GetStdHandle(DWORD);
__declspec(dllimport) int __stdcall WriteFile(HANDLE, const void *, DWORD, DWORD *, void *);
__declspec(dllimport) void __stdcall ExitProcess(unsigned);

static const char msg[] = "Hello from an OmniForge PE fixture\r\n";

__declspec(dllexport) int answer(void) { return 42; }
__declspec(dllexport) int add(int a, int b) { return a + b; }

void mainCRTStartup(void) {
  DWORD n;
  WriteFile(GetStdHandle((DWORD)-11), msg, sizeof msg - 1, &n, 0);
  ExitProcess((unsigned)answer());
}
