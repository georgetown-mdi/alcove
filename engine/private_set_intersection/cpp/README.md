# PSI - C++

Private Set Intersection protocol based on ECDH.

## Build and test

From `engine/`. Build the libraries, the native addon and the tests, and run
the tests

```
cmake -B build-native
cmake --build build-native -j 4
ctest --test-dir build-native --output-on-failure
```

Build without optimization, and with the assertions in BoringSSL and abseil, as
the engine's CI does

```
cmake -B build-debug -DCMAKE_BUILD_TYPE=Debug
```

Build and run benchmarks

```
cmake -B build-native -DPSI_BENCHMARK=ON
cmake --build build-native -j 4 --target masking_benchmark
build-native/masking_benchmark
```
