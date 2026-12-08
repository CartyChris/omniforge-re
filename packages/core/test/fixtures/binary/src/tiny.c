/* OmniForge Binary Lab test fixture (written for this repository; public domain / CC0). Freestanding: no libc, no syscalls
 * that matter — it exists to be parsed and disassembled, not run. Built for aarch64, i386 and big-endian MIPS by ../build.sh. */
const char banner[] = "OmniForge tiny fixture";
volatile int sink;

__attribute__((noinline)) int answer(void) { return 42; }

__attribute__((noinline)) int pick(int n) {
  if (n > 3) return answer();
  return n * 2;
}

void _start(void) {
  sink = pick(banner[0]);
  for (;;) {}
}
