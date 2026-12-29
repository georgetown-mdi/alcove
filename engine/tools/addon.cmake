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
target_include_directories(psi_native SYSTEM PRIVATE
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
  target_link_options(psi_native PRIVATE -Wl,-undefined,dynamic_lookup)
elseif(MSVC)
  # Windows has no such link: the import library of a Node release names them.
  file(DOWNLOAD https://nodejs.org/download/release/v22.23.3/win-x64/node.lib
    ${CMAKE_BINARY_DIR}/node.lib
    EXPECTED_HASH SHA256=c243185f2347870cadb637c909bf123fc703dc65dbfa769b17ec45a4b661d782)
  target_link_libraries(psi_native PRIVATE ${CMAKE_BINARY_DIR}/node.lib)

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
  target_link_options(psi_native PRIVATE
    -pthread -Wl,-S -Wl,--version-script,${SRC}/napi/napi.lds)
  set_target_properties(psi_native PROPERTIES LINK_DEPENDS ${SRC}/napi/napi.lds)
endif()
