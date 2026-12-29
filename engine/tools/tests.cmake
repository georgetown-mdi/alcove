# The C++ tests, run by `ctest`, and the masking benchmark. Under Emscripten the
# batched-encode, match and vectors tests are one Node program.

set(PACKED ${SRC}/cpp/packed)
# Plain Node programs. The stack: libc++'s regex, which vectors_test reads its
# file with, recurses per character, past Emscripten's default 64 KiB.
set(node_program -flto -sMALLOC=emmalloc -sENVIRONMENT=node
  -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 -sSTACK_SIZE=8MB)

if(PSI_TESTS)
  set(INSTALL_GTEST OFF)
  FetchContent_Declare(googletest
    URL https://github.com/google/googletest/releases/download/v1.17.0/googletest-1.17.0.tar.gz
    URL_HASH SHA256=65fab701d9829d38cb77c14acdc431d2108bfdbf8979e40eb8ae567edf10b27c
    EXCLUDE_FROM_ALL)
  FetchContent_MakeAvailable(googletest)
  enable_testing()

  function(psi_test name)
    add_executable(${name} ${ARGN})
    target_link_libraries(${name} PRIVATE psi_core GTest::gmock GTest::gtest_main)
    add_test(NAME ${name} COMMAND ${name})
    # vectors_test finds its file from these two.
    set_tests_properties(${name} PROPERTIES ENVIRONMENT
      "TEST_SRCDIR=${CMAKE_SOURCE_DIR};TEST_WORKSPACE=.")
  endfunction()

  if(EMSCRIPTEN)
    psi_test(packed_tests
      ${PACKED}/batched_encode_test.cpp
      ${PACKED}/match_test.cpp
      ${PACKED}/vectors_test.cpp)
    target_link_options(packed_tests PRIVATE ${node_program}
      "SHELL:--embed-file ${PACKED}/testdata/psi-p384-masking-vectors.json@/testdata/psi-p384-masking-vectors.json")
  else()
    psi_test(package_test ${SRC}/cpp/package_test.cpp)
    psi_test(masking_test ${PACKED}/masking_test.cpp)
    psi_test(match_test ${PACKED}/match_test.cpp)
    psi_test(vectors_test ${PACKED}/vectors_test.cpp)
    psi_test(batched_encode_test ${PACKED}/batched_encode_test.cpp)
    # These replace the global operator new with one that fails chosen
    # allocations.
    set(failing ${PACKED}/failing_allocator.cpp)
    psi_test(masking_allocation_test ${PACKED}/masking_allocation_test.cpp ${failing})
    psi_test(match_allocation_test ${PACKED}/match_allocation_test.cpp ${failing})
    psi_test(packed_binding_test ${SRC}/napi/packed_binding_test.cpp ${failing})
  endif()
endif()

if(PSI_BENCHMARK)
  set(BENCHMARK_ENABLE_TESTING OFF)
  set(BENCHMARK_ENABLE_INSTALL OFF)
  FetchContent_Declare(benchmark
    URL https://github.com/google/benchmark/archive/refs/tags/v1.9.2.tar.gz
    URL_HASH SHA256=409075176168dc46bbb81b74c1b4b6900385b5d16bfc181d678afb060d928bd3
    EXCLUDE_FROM_ALL)
  FetchContent_MakeAvailable(benchmark)
  add_executable(masking_benchmark ${PACKED}/masking_benchmark.cpp)
  target_link_libraries(masking_benchmark PRIVATE psi_core benchmark::benchmark_main)
  if(EMSCRIPTEN)
    target_link_options(masking_benchmark PRIVATE ${node_program})
  endif()
endif()
