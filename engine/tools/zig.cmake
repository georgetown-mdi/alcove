# CMake toolchain file for the Linux prebuilds. zig cc links its own C++
# runtime into the addon, and its target, not the building machine, sets the
# glibc floor. ZIG_TARGET is, for example, x86_64-linux-gnu.2.28 or
# aarch64-linux-musl. `zig` is the one on PATH.
set(CMAKE_TRY_COMPILE_PLATFORM_VARIABLES ZIG_TARGET)
set(CMAKE_SYSTEM_NAME Linux)
string(REGEX MATCH "^[^-]+" CMAKE_SYSTEM_PROCESSOR "${ZIG_TARGET}")
# CMake's check of a linked program passes -Wl,-v, which zig refuses.
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
set(CMAKE_C_COMPILER zig cc -target ${ZIG_TARGET})
set(CMAKE_CXX_COMPILER zig c++ -target ${ZIG_TARGET})
# CMake takes no arguments after the assembler's name, as it does above.
set(CMAKE_ASM_COMPILER zig)
set(CMAKE_ASM_COMPILER_ARG1 "cc -target ${ZIG_TARGET}")
set(CMAKE_ASM_COMPILER_ID Clang)
foreach(lang C CXX ASM)
  set(CMAKE_${lang}_ARCHIVE_CREATE "zig ar qc <TARGET> <OBJECTS>")
  set(CMAKE_${lang}_ARCHIVE_FINISH "zig ranlib <TARGET>")
endforeach()
