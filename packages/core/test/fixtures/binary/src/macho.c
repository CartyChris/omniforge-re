/* OmniForge Binary Lab test fixture (written for this repository; public domain / CC0). Linked with ld64.lld against the
 * tiny libSystem.tbd stub next to it (no Apple SDK needed); both slices are joined into a universal binary with llvm-lipo. */
int puts(const char *);

__attribute__((noinline)) int answer(void) { return 42; }

int main(void) {
  puts("Hello from an OmniForge Mach-O fixture");
  return answer();
}
