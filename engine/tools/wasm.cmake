# The WebAssembly module, once for each place it loads, and its tests' flags.
# Each output is one JavaScript file holding the module as base64.

function(psi_wasm environment es6)
  set(target psi_wasm_${environment})
  add_executable(${target}
    ${SRC}/javascript/cpp/package.cpp
    ${SRC}/javascript/cpp/packed.cpp)
  target_link_libraries(${target} PRIVATE psi_core)
  target_link_options(${target} PRIVATE
    --bind -flto --closure 1
    -sMALLOC=emmalloc
    -sALLOW_MEMORY_GROWTH=1
    -sASSERTIONS=0
    -sSINGLE_FILE=1
    -sDISABLE_EXCEPTION_CATCHING=1
    -sNODEJS_CATCH_EXIT=0
    -sERROR_ON_UNDEFINED_SYMBOLS=0  # POSIX popen, __Unwind_GetIP
    -sMODULARIZE=1
    -sDYNAMIC_EXECUTION=0           # a page's CSP needs no 'unsafe-eval'
    -sPRINTF_LONG_DOUBLE=1
    -sEXPORT_ES6=${es6}
    -sENVIRONMENT=${ARGN})
endfunction()

psi_wasm(node 0 node)
psi_wasm(web 1 web,webview)
psi_wasm(worker 1 worker)
