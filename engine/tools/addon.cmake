# The native Node-API addon, psi_native.node.

FetchContent_Declare(node_api_headers
  URL https://registry.npmjs.org/node-api-headers/-/node-api-headers-1.9.0.tgz
  URL_HASH SHA256=6cbfac49542194ae2c8f1dee5fa2dc00d66bec9cbf3b59e3a4e5f16d14eb0d19)
FetchContent_Declare(node_addon_api
  URL https://registry.npmjs.org/node-addon-api/-/node-addon-api-8.9.0.tgz
  URL_HASH SHA256=19b87e2ce3a77fec0121ac97d7db088aae28aacfff481adab50d5f61b70e68f4)
FetchContent_MakeAvailable(node_api_headers node_addon_api)

add_library(psi_native MODULE
  ${SRC}/napi/packed_napi.cpp
  ${SRC}/napi/psi_napi.cpp)
target_include_directories(psi_native PRIVATE
  ${node_addon_api_SOURCE_DIR} ${node_api_headers_SOURCE_DIR}/include)
# NAPI_VERSION fixes the ABI, so an addon built against one Node loads in any
# later one. EXCEPTIONS_ALL makes node-addon-api turn any C++ exception leaving
# a callback, including a std::bad_alloc from its own wrapper code, into a
# JavaScript error. SWALLOW makes it drop such an error, rather than abort the
# process, when it cannot be thrown because the thread is being terminated.
target_compile_definitions(psi_native PRIVATE
  NAPI_VERSION=8
  NODE_ADDON_API_DISABLE_DEPRECATED
  NODE_ADDON_API_CPP_EXCEPTIONS_ALL
  NODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS)
target_link_libraries(psi_native PRIVATE psi_core)
# $<1:...> keeps the Visual Studio generator from adding a Release/ folder.
set_target_properties(psi_native PROPERTIES
  PREFIX "" SUFFIX ".node"
  LIBRARY_OUTPUT_DIRECTORY $<1:${CMAKE_BINARY_DIR}>)

# Node supplies the Node-API functions when it loads the addon, so the link
# leaves them undefined.
if(APPLE)
  # A BoringSSL function missing from the link would be left undefined too, and
  # come from node's OpenSSL: psi_engine_build.yaml checks the names.
  target_link_options(psi_native PRIVATE -Wl,-undefined,dynamic_lookup
    -Wl,-exported_symbol,_napi_register_module_v1)
elseif(MSVC)
  # Windows has no such link: an import library names them. This one holds the
  # Node-API functions alone. A Node release's node.lib also holds node.exe's
  # OpenSSL, which the link could take in place of BoringSSL.
  set(node_api_lib ${CMAKE_BINARY_DIR}/node_api.lib)
  execute_process(
    COMMAND ${CMAKE_AR} /nologo /machine:x64
      /def:${node_api_headers_SOURCE_DIR}/def/node_api.def /out:${node_api_lib}
    COMMAND_ERROR_IS_FATAL ANY)
  target_link_libraries(psi_native PRIVATE ${node_api_lib})

  enable_language(RC)
  string(REGEX MATCHALL "[0-9]+" version_numbers "${PSI_VERSION}")
  list(JOIN version_numbers "," version_numbers)
  file(CONFIGURE OUTPUT generated/psi_native_version.h @ONLY CONTENT
"#define PSI_VERSION_NUMBERS @version_numbers@
#define PSI_VERSION_TEXT \"@PSI_VERSION@\"
")
  target_sources(psi_native PRIVATE ${SRC}/napi/psi_native.rc)
else()
  # -S: no debug sections, which zig's own C++ runtime carries and which name
  # the build folder. napi.lds exports the Node entry point alone; it says why.
  # -z nodelete: Node unloads an addon that only a worker loaded before that
  # worker's thread ends, and the C++ runtime then calls its own exit routine in
  # the addon (napi/psi_napi.cpp). napi/check-libc-floor.sh fails an addon
  # without it.
  target_link_options(psi_native PRIVATE
    -pthread -Wl,-S -Wl,-z,nodelete -Wl,--version-script,${SRC}/napi/napi.lds)
  set_target_properties(psi_native PROPERTIES LINK_DEPENDS ${SRC}/napi/napi.lds)
  if(DEFINED ZIG_TARGET)
    # Another compiler's link takes these functions from libc. A section for
    # each lets the link drop the ones nothing calls, which
    # napi/check-libc-floor.sh relies on.
    target_sources(psi_native PRIVATE ${SRC}/napi/stack_protector.c)
    set_source_files_properties(${SRC}/napi/stack_protector.c PROPERTIES
      COMPILE_OPTIONS -ffunction-sections)
  endif()
endif()
