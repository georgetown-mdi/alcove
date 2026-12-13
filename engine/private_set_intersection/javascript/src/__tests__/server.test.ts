import PSI from '../wasm_node'
import { ERROR_INSTANCE_DELETED } from '../implementation/constants'
import { PSILibrary } from '../implementation/psi'

let psi: PSILibrary
beforeAll(async () => {
  psi = await PSI()
})

describe('PSI Server', () => {
  test('It should create a setup message (Raw)', async () => {
    const server = psi.server!.createWithNewKey()
    const fpr = 0.01
    const numClientElements = 10
    const serverInputs = Array.from({ length: 100 }, (_, i) => `Element ${i}`)

    const setup = server.createSetupMessage(
      fpr,
      numClientElements,
      serverInputs,
      psi.dataStructure.Raw
    )

    const bits = setup.getRaw()!.getEncryptedElementsList()
    expect(bits.constructor).toStrictEqual(Array)
    expect(bits.length).toStrictEqual(100)
  })

  test('It should throw if attempting to create a setup message after deletion', async () => {
    const server = psi.server!.createWithNewKey()
    const fpr = 0.01
    const numClientElements = 10
    const serverInputs = Array.from({ length: 100 }, (_, i) => `Element ${i}`)

    server.delete()

    expect(
      server.createSetupMessage.bind(
        server,
        fpr,
        numClientElements,
        serverInputs
      )
    ).toThrow(ERROR_INSTANCE_DELETED)
  })

  test('It should ignore fpr and numClientInputs', async () => {
    const server = psi.server!.createWithNewKey()
    const serverInputs = Array.from({ length: 100 }, (_, i) => `Element ${i}`)

    const setup = server.createSetupMessage(0.01, 10, serverInputs)
    const other = server.createSetupMessage(0.5, Infinity, serverInputs)

    expect(other.serializeBinary()).toStrictEqual(setup.serializeBinary())
  })

  test("It should throw the engine's message when it refuses a request", async () => {
    const server = psi.server!.createWithNewKey(false)
    const client = psi.client!.createWithNewKey(true)
    const request = client.createRequest(['Element 0'])

    expect(server.processRequest.bind(server, request)).toThrow(
      new Error(
        'Client expects `reveal_intersection` = 1, but it is actually 0'
      )
    )
  })
})
