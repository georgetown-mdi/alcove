import alias from '@rollup/plugin-alias'
import commonjs from '@rollup/plugin-commonjs'
import resolve from '@rollup/plugin-node-resolve'
import replace from '@rollup/plugin-replace'
import terser from '@rollup/plugin-terser'
import typescript from 'rollup-plugin-typescript2'

const SRC = 'private_set_intersection/javascript/src'
const DIST = 'private_set_intersection/javascript/dist'

// Order of plugins matters: the build is transformed for Node or the browser
// before the module aliases resolve.
const plugins = ({ node }) => [
  ...(node
    ? [
        // UGLY hack to 'fix' nodejs complaining about 'window' and 'self'
        replace({
          'return this || window || global || self ||':
            'return this || global ||',
          delimiters: ['', ''],
          preventAssignment: true
        })
      ]
    : []),
  resolve(node ? { preferBuiltins: true } : { browser: true }),
  // The Node module emscripten emits is CommonJS.
  commonjs(),
  alias({
    entries: [
      // `import psi from 'psi_*'` names the emscripten module the build copies
      // into bin/.
      {
        find: /^psi_(.*)$/,
        replacement: './private_set_intersection/javascript/bin/psi_$1.js'
      }
    ]
  }),
  typescript({
    verbosity: 2
  })
]

// Each bundle's default export loads a new packed engine (src/packed).
const bundle = ({ input, file, format, node, external }) => ({
  input: `${SRC}/${input}`,
  ...(external && { external }),
  output: {
    file: `${DIST}/${file}`,
    sourcemap: true,
    format,
    name: 'PSI',
    exports: 'auto',
    plugins: [terser()]
  },
  plugins: plugins({ node })
})

const outputs = [
  bundle({
    input: 'packed_wasm_node.ts',
    file: 'psi_wasm_node.js',
    format: 'cjs',
    node: true
  }),
  bundle({
    input: 'packed_wasm_web.ts',
    file: 'psi_wasm_web.js',
    format: 'umd',
    node: false
  }),
  bundle({
    input: 'packed_wasm_worker.ts',
    file: 'psi_wasm_worker.js',
    format: 'umd',
    node: false
  }),
  // The native (Node-only) N-API engine. The addon is resolved at runtime by
  // node-gyp-build (kept external so it is required from node_modules, not
  // inlined) from the prebuilds shipped beside this bundle under
  // prebuilds/<platform>-<arch>/.
  bundle({
    input: 'packed_native_node.ts',
    file: 'psi_native_node.js',
    format: 'cjs',
    node: true,
    external: ['node-gyp-build']
  })
]

export default outputs
