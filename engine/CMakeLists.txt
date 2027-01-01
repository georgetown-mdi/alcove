# Builds the PSI engine: the native addon and the C++ tests with an ordinary
# compiler, and the WebAssembly module and its tests under `emcmake cmake`.
# engine/README.md, Building, has the commands.

cmake_minimum_required(VERSION 3.25)

# One version, engine/package.json's, reaches the engine, the WebAssembly
# module and the Windows addon's version resource.
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS package.json)
file(READ package.json package_json)
string(JSON PSI_VERSION GET "${package_json}" version)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
# /MT: the addon names no C or C++ runtime file, which a user would have to
# install.
set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreaded)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

project(psi_engine LANGUAGES C CXX)

if(NOT MSVC)
  enable_language(ASM)
  # -O2, not CMake's -O3. -w: a dependency's warnings differ by compiler.
  set(CMAKE_C_FLAGS_RELEASE "-O2 -DNDEBUG")
  set(CMAKE_CXX_FLAGS_RELEASE "-O2 -DNDEBUG")
  add_compile_options(-w)
endif()
if(EMSCRIPTEN)
  add_compile_options(-fno-exceptions -fno-strict-aliasing -funsigned-char
                      -fomit-frame-pointer)
else()
  set(CMAKE_POSITION_INDEPENDENT_CODE ON)
endif()
if(APPLE)
  add_compile_options(-fstack-protector -D_FORTIFY_SOURCE=1
                      -fno-omit-frame-pointer)
  add_link_options(-Wl,-dead_strip)
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  # napi/check-libc-floor.sh fails a shipped addon built without this. In a zig
  # link, napi/stack_protector.c has the functions that it and _FORTIFY_SOURCE
  # call.
  add_compile_options(-fstack-protector-strong)
  # _FORTIFY_SOURCE needs an optimizing build, and musl's headers ignore it.
  if(NOT ZIG_TARGET MATCHES "-musl")
    add_compile_options(
      $<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:-U_FORTIFY_SOURCE>
      $<$<CONFIG:Release,RelWithDebInfo,MinSizeRel>:-D_FORTIFY_SOURCE=3>)
  endif()
  if(NOT DEFINED ZIG_TARGET)
    add_link_options(-Wl,-z,relro,-z,now)
  endif()
elseif(MSVC)
  add_compile_definitions(NOMINMAX _WIN32_WINNT=0x0601)
  add_compile_options(/Gw)
endif()

# --- Dependencies -----------------------------------------------------------
# Each is a release archive held to its sha256. engine/DEPENDENCY_PINS.md says
# how each moves.

include(FetchContent)
set(BUILD_TESTING OFF)
if(NOT MSVC)
  # A failed check in either library names its source file, so without this the
  # build folder's own path would be in the binary, and two machines' builds
  # would differ.
  add_compile_options(
    -ffile-prefix-map=${FETCHCONTENT_BASE_DIR}/boringssl-src=external/boringssl+
    -ffile-prefix-map=${FETCHCONTENT_BASE_DIR}/absl-src=external/abseil-cpp+)
endif()

# The first patch adds OPENSSL_thread_stop(), which the addon calls when its
# worker thread ends (napi/psi_napi.cpp). The second adds
# EC_POINT_point2oct_batch(), which encodes each masked batch with one field
# inversion.
#
# Both must apply whole and, with -F0, with every context line as it was;
# engine/DEPENDENCY_PINS.md, Moving the patched BoringSSL. SOURCE_SUBDIR names no
# directory, so BoringSSL's own CMakeLists, which needs NASM on Windows and
# builds more than libcrypto, is not run.
#
# FetchContent patches again only when the text of PATCH_COMMAND changes, so
# each patch's sha256 is in it. In a folder that holds patched source, an edited
# patch then stops the build; -f keeps patch from asking whether to reverse one.
set(thread_stop_patch
  ${CMAKE_SOURCE_DIR}/patches/boringssl_openssl_thread_stop.patch)
set(point2oct_patch
  ${CMAKE_SOURCE_DIR}/patches/boringssl_point2oct_batch.patch)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  ${thread_stop_patch} ${point2oct_patch})
file(SHA256 ${thread_stop_patch} thread_stop_sha256)
file(SHA256 ${point2oct_patch} point2oct_sha256)
FetchContent_Declare(boringssl
  URL https://github.com/google/boringssl/releases/download/0.20250514.0/boringssl-0.20250514.0.tar.gz
  URL_HASH SHA256=71ef1eb84a035a033ad55867f89a141ddb2e5c5829dd4035ea7803bfff0257ed
  PATCH_COMMAND
    ${CMAKE_COMMAND} -E echo
    "Applying patches ${thread_stop_sha256} and ${point2oct_sha256}. If one fails in a build folder used before, configure a new build folder."
  COMMAND patch -p1 -F0 -f -i ${thread_stop_patch}
  COMMAND patch -p1 -F0 -f -i ${point2oct_patch}
  SOURCE_SUBDIR none)
FetchContent_Declare(absl
  URL https://github.com/abseil/abseil-cpp/releases/download/20250512.0/abseil-cpp-20250512.0.tar.gz
  URL_HASH SHA256=7262daa7c1711406248c10f41026d685e88223bc92817d16fb93c19adb57f669
  EXCLUDE_FROM_ALL)
set(ABSL_PROPAGATE_CXX_STD ON)
set(ABSL_MSVC_STATIC_RUNTIME ON)
FetchContent_MakeAvailable(boringssl absl)

# BoringSSL's libcrypto, from the source list its release carries.
include(${boringssl_SOURCE_DIR}/gen/sources.cmake)
set(crypto_sources ${BCM_SOURCES} ${CRYPTO_SOURCES})
if(NOT MSVC)
  list(APPEND crypto_sources ${BCM_SOURCES_ASM} ${CRYPTO_SOURCES_ASM})
endif()
list(TRANSFORM crypto_sources PREPEND ${boringssl_SOURCE_DIR}/)
add_library(crypto STATIC ${crypto_sources})
# Not SYSTEM, here or in tools/addon.cmake: -isystem is searched after the
# folders in CPATH, where a machine's own OpenSSL headers can be.
target_include_directories(crypto PUBLIC ${boringssl_SOURCE_DIR}/include)
target_compile_definitions(crypto PRIVATE BORINGSSL_IMPLEMENTATION)
if(MSVC)
  target_compile_definitions(crypto PRIVATE OPENSSL_NO_ASM WIN32_LEAN_AND_MEAN)
  target_compile_options(crypto PRIVATE -utf-8)
  target_link_libraries(crypto PUBLIC advapi32 ws2_32)
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  target_compile_definitions(crypto PRIVATE _XOPEN_SOURCE=700)
  # mem.cc names three allocator functions weakly, so the process that loads the
  # addon could supply them. This define, which only mem.cc gets, leaves them out.
  set_source_files_properties(${boringssl_SOURCE_DIR}/crypto/mem.cc PROPERTIES
    COMPILE_DEFINITIONS __EDK2_BORINGSSL__)
endif()

# --- The engine -------------------------------------------------------------

set(SRC ${CMAKE_SOURCE_DIR}/private_set_intersection)
set(VERSION_LABEL ${PSI_VERSION})
configure_file(${SRC}/cpp/package.h.templ
               ${CMAKE_BINARY_DIR}/generated/private_set_intersection/cpp/package.h
               @ONLY)

add_library(psi_core STATIC
  ${SRC}/cpp/package.cpp
  ${SRC}/napi/packed_binding.cpp
  ${SRC}/cpp/packed/match.cpp
  ${SRC}/cpp/packed/key.cpp
  ${SRC}/cpp/packed/masking.cpp
  ${SRC}/cpp/packed/suite.cpp)
target_include_directories(psi_core PUBLIC
  ${CMAKE_SOURCE_DIR} ${CMAKE_BINARY_DIR}/generated)
target_link_libraries(psi_core PUBLIC
  absl::statusor absl::status absl::strings absl::span crypto)

if(EMSCRIPTEN)
  include(tools/wasm.cmake)
else()
  include(tools/addon.cmake)
endif()

# --- Tests and benchmarks ---------------------------------------------------

option(PSI_TESTS "Build the C++ tests" ON)
option(PSI_BENCHMARK "Build the masking benchmark" OFF)
if(PSI_TESTS OR PSI_BENCHMARK)
  include(tools/tests.cmake)
endif()
