//
// Copyright 2026 the authors listed in CONTRIBUTORS.md
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//

// What -fstack-protector-strong and _FORTIFY_SOURCE call, for the addons zig
// links. Without this file the link takes them from zig's compiler_rt
// (lib/compiler_rt/ssp.zig) ahead of libc's. By that source, those in an
// optimized build do not end the process, copy without comparing the sizes,
// and give arm64 code the same guard in every process. They are weak, so these
// replace them.
//
// The linker drops a function here that nothing calls, and its message with
// it: check-libc-floor.sh looks for the messages in the built addon.

// The functions below are what _FORTIFY_SOURCE would have this file call.
#undef _FORTIFY_SOURCE

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#pragma GCC visibility push(hidden)

#define STOP(message)                                         \
  do {                                                        \
    (void)!write(STDERR_FILENO, message, sizeof message - 1); \
    abort();                                                  \
  } while (0)

_Noreturn void __stack_chk_fail(void) {
  STOP("The PSI engine stopped this program because memory on its stack was "
       "overwritten. Please report this.\n");
}

_Noreturn void __chk_fail(void) {
  STOP("The PSI engine stopped this program because it was about to write past "
       "the end of a buffer. Please report this.\n");
}

#ifdef __aarch64__
// x64 code reads libc's guard, which is random, from the thread's own block.
uintptr_t __stack_chk_guard;

// Priority 0 runs before every other constructor in the addon. No function that
// reads the guard may be running while it changes, this one included.
__attribute__((constructor(0), no_stack_protector)) static void set_guard(
    void) {
  if (getentropy(&__stack_chk_guard, sizeof __stack_chk_guard) != 0) {
    STOP("The PSI engine stopped this program because the system gave it no "
         "random bytes. Check that its sandbox or container allows the "
         "getrandom system call.\n");
  }
  // As in glibc, the first byte is zero, so that a string read past its end
  // stops before the guard.
  *(unsigned char *)&__stack_chk_guard = 0;
}
#endif

// Every sized copy ssp.zig defines. `room` is the destination's size.

void *__memcpy_chk(void *to, const void *from, size_t n, size_t room) {
  if (n > room) __chk_fail();
  return memcpy(to, from, n);
}

void *__memmove_chk(void *to, const void *from, size_t n, size_t room) {
  if (n > room) __chk_fail();
  return memmove(to, from, n);
}

void *__memset_chk(void *to, int byte, size_t n, size_t room) {
  if (n > room) __chk_fail();
  return memset(to, byte, n);
}

char *__strcpy_chk(char *to, const char *from, size_t room) {
  if (strlen(from) >= room) __chk_fail();
  return strcpy(to, from);
}

char *__strncpy_chk(char *to, const char *from, size_t n, size_t room) {
  if (n > room) __chk_fail();
  return strncpy(to, from, n);
}

char *__strcat_chk(char *to, const char *from, size_t room) {
  size_t used = strnlen(to, room);
  if (strlen(from) >= room - used) __chk_fail();
  return strcat(to, from);
}

char *__strncat_chk(char *to, const char *from, size_t n, size_t room) {
  size_t used = strnlen(to, room);
  if (strnlen(from, n) >= room - used) __chk_fail();
  return strncat(to, from, n);
}

#pragma GCC visibility pop
