/* OmniForge Binary Lab test fixture (written for this repository; public domain / CC0). Built by ../build.sh. */
#include <stdio.h>

__attribute__((noinline)) int answer(void) { return 42; }

__attribute__((noinline)) int classify(int n) {
  if (n < 0) return -1;
  if (n == 0) return 0;
  if (n > 100) return 2;
  return 1;
}

__attribute__((noinline)) int sum_to(int n) {
  int s = 0;
  for (int i = 1; i <= n; i++) s += i;
  return s;
}

int main(int argc, char **argv) {
  (void)argv;
  puts("Hello, OmniForge Binary Lab!");
  printf("answer=%d classify=%d sum=%d\n", answer(), classify(argc - 2), sum_to(argc + 9));
  return 0;
}
