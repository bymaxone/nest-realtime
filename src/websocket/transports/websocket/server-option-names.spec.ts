/**
 * @fileoverview The names the adapter gives an own key are the names the pinned `cors`, engine.io and Socket.IO read.
 * @layer transport
 *
 * The lists are the library's account of what those packages read off the objects they copy. A version that reads a
 * name the lists do not hold would answer it from `Object.prototype`, so the sources of the installed versions are
 * scanned and the test fails on a name that is in none of the lists.
 *
 * The scan follows property access (also optional and bracket access), the `in` check, destructuring and a local alias of
 * the options object, in every file of the package that is not a test. The objects engine.io copies once more, the
 * cookie and per-message deflate options, are scanned in `cookie` and `ws`. Not scanned, and stated as limits: the zlib
 * options, which Node reads in its own sources and which are listed here from its documentation, and the objects a host
 * nests inside those (`zlibDeflateOptions`, `zlibInflateOptions`), which are the host's own.
 */
import { mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  COMPRESSION_OWN_NAMES,
  COOKIE_OWN_NAMES,
  CORS_OWN_NAMES,
  DEFLATE_OWN_NAMES,
  SERVER_INSTANCE_NAMES,
  SERVER_OWN_NAMES,
  SOCKET_LAZY_NAMES,
  STANDARD_OBJECT_PROTOTYPE_NAMES,
  corsWithOwnNames,
  placeFirst,
  plantedKeyCount,
  plantedKeyMessage,
  serverOptionsWithOwnNames,
  shadowDecoder,
  shadowServerInstance,
  shadowSocket
} from './server-option-names'

/** The names `cors` reads that its defaults name: the copy has them as its own, so nothing planted can answer. */
const CORS_DEFAULTED_NAMES = [
  'methods',
  'optionsSuccessStatus',
  'origin',
  'preflightContinue'
] as const

/** The names engine.io reads off the server options that its defaults name. */
const SERVER_DEFAULTED_NAMES = [
  'allowEIO3',
  'allowUpgrades',
  'cors',
  'httpCompression',
  'httpRequestBodyTimeout',
  'maxBufferedChunks',
  'maxHttpBufferSize',
  'pingInterval',
  'pingTimeout',
  'transports',
  'upgradeTimeout',
  'wsEngine'
] as const

/**
 * The names that look like options in the sources of those packages and are not: what a broadcast or a write takes per
 * call, and what only the uWebSockets server reads, which this library never creates.
 */
const NOT_SERVER_OPTION_NAMES: Readonly<Record<string, string>> = {
  compress: 'a per-write flag of a socket, not a server option',
  compression: 'read only by the uWebSockets server',
  except: 'a broadcast operator flag',
  flags: 'a broadcast operator field',
  idleTimeout: 'read only by the uWebSockets server',
  maxBackpressure: 'read only by the uWebSockets server',
  preEncoded: 'a per-packet flag of a client',
  rooms: 'a broadcast operator field',
  volatile: 'a per-packet flag of a client',
  strict: "an option of the v3 parser's utf8 encoder, which the parser gives itself",
  wsPreEncoded: 'a per-packet field engine.io sets for the ws transport',
  wsPreEncodedFrame: 'a per-packet field engine.io sets for the ws transport'
}

/** The names the `cookie` package reads that engine.io's cookie defaults name, and the one it reads only to parse. */
const COOKIE_DEFAULTED_NAMES = ['httpOnly', 'path', 'sameSite'] as const

/** What `cookie` reads of its options that is not read from the object engine.io hands it to write a cookie. */
const COOKIE_NOT_WRITTEN_NAMES: Readonly<Record<string, string>> = {
  decode: 'read only when a cookie is parsed, which engine.io does without options'
}

/** The names `ws` reads of per-message deflate that engine.io's default or `ws` itself sets. */
const DEFLATE_SET_NAMES = ['isServer', 'maxPayload', 'threshold'] as const

/** The directory of a package installed next to `neighbour`, as both a flat `node_modules` and pnpm's links lay it out. */
const siblingDir = (name: string, neighbour: string): string =>
  realpathSync(join(dirname(neighbour), name))

const socketIoDir = dirname(require.resolve('socket.io/package.json'))
const engineIoDir = siblingDir('engine.io', socketIoDir)
const corsDir = join(siblingDir('cors', engineIoDir), 'lib')
const cookieDir = siblingDir('cookie', engineIoDir)
const wsDeflateDir = join(siblingDir('ws', engineIoDir), 'lib')

/** Every `.js` file under `directory` (only the one named `only`, when given), with its comments taken out. */
function sources(directory: string, only?: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path, only)
    if (!entry.name.endsWith('.js') || (only !== undefined && entry.name !== only)) return []
    return [
      readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
    ]
  })
}

/** The names read off any of `carriers`, or off a local alias of one: property and bracket access, `in`, destructuring. */
function namesRead(directory: string, carriers: readonly string[], only?: string): Set<string> {
  const names = new Set<string>()
  for (const text of sources(directory, only)) {
    const ids = new Set<string>(carriers)
    const alias = new RegExp(
      `(?:const|let|var)\\s+(\\w+)\\s*=\\s*(?:this\\.)?(?:${carriers.join('|')})\\s*(?:;|,|\\n)`,
      'g'
    )
    for (const match of text.matchAll(alias)) ids.add(match[1] as string)
    for (const id of ids) {
      const carrier = `(?:this\\.)?${id}`
      const patterns = [
        new RegExp(`\\b${carrier}\\??\\.([A-Za-z0-9_]+)`, 'g'),
        new RegExp(`\\b${carrier}\\??\\.?\\[\\s*['"]([A-Za-z0-9_]+)['"]\\s*\\]`, 'g'),
        new RegExp(`['"]([A-Za-z0-9_]+)['"]\\s+in\\s+${carrier}\\b`, 'g')
      ]
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) names.add(match[1] as string)
      }
      const destructuring = new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${carrier}\\b`, 'g')
      for (const match of text.matchAll(destructuring)) {
        for (const part of (match[1] as string).split(',')) {
          const name = part.trim().split(/[:=\s]/)[0]
          if (name && !name.startsWith('...')) names.add(name)
        }
      }
    }
  }
  return names
}

/** What `known` does not hold of `read`. */
const missing = (read: Set<string>, known: readonly string[]): string[] =>
  [...read].filter((name) => !known.includes(name))

describe('the option names the adapter gives an own key', () => {
  // Scenario: every name the installed cors package reads. Expected: it is in the list of names given an own key or in
  // the list of names its defaults hold, so no name is left for a planted key to answer.
  it('hold every name the installed cors package reads', () => {
    const known = [...CORS_OWN_NAMES, ...CORS_DEFAULTED_NAMES]

    expect(missing(namesRead(corsDir, ['options', 'corsOptions']), known)).toStrictEqual([])
  })

  // Scenario: every name the installed engine.io and Socket.IO read. Expected: each is in a list, or is one that is not a
  // server option, with the reason.
  it.each([
    ['engine.io', join(engineIoDir, 'build')],
    ['socket.io', join(socketIoDir, 'dist')]
  ])('hold every name the installed %s reads', (_name, directory) => {
    const known = [
      ...SERVER_OWN_NAMES,
      ...SERVER_DEFAULTED_NAMES,
      ...Object.keys(NOT_SERVER_OPTION_NAMES)
    ]

    expect(missing(namesRead(directory, ['opts', '_opts', 'options']), known)).toStrictEqual([])
  })

  // Scenario: the cookie options engine.io copies once more and hands the `cookie` package, and the per-message deflate
  // options it hands `ws`. Expected: every name those read is in a list.
  it('hold every name the installed cookie package reads', () => {
    const known = [
      ...COOKIE_OWN_NAMES,
      ...COOKIE_DEFAULTED_NAMES,
      ...Object.keys(COOKIE_NOT_WRITTEN_NAMES)
    ]

    expect(missing(namesRead(cookieDir, ['opt', 'options']), known)).toStrictEqual([])
  })

  it('hold every name the installed ws reads of per-message deflate', () => {
    const known = [...DEFLATE_OWN_NAMES, ...DEFLATE_SET_NAMES]

    expect(
      missing(namesRead(wsDeflateDir, ['options', '_options'], 'permessage-deflate.js'), known)
    ).toStrictEqual([])
  })

  // Scenario: the names of an `httpCompression` block. Expected: the options Node's zlib streams read, plus
  // engine.io's `threshold`. They are written out here because the module's own list is what every other case in
  // this file reads, so a name dropped from it would drop from them too and nothing would notice.
  it('hold every option of a zlib stream and the engine.io threshold', () => {
    expect([...COMPRESSION_OWN_NAMES]).toStrictEqual([
      'chunkSize',
      'dictionary',
      'finishFlush',
      'flush',
      'info',
      'level',
      'maxOutputLength',
      'memLevel',
      'params',
      'strategy',
      'threshold',
      'windowBits'
    ])
  })

  // Scenario: the default engine.io gives `httpCompression`, which the adapter states itself so that it has the keys.
  // Expected: the installed version's default is the one the adapter states, a threshold of 1024.
  it('state the default of httpCompression the installed engine.io has', () => {
    const server = readFileSync(join(engineIoDir, 'build', 'server.js'), 'utf8')

    expect(server).toMatch(/httpCompression:\s*\{\s*threshold:\s*1024,?\s*\}/)
  })

  // Scenario: the lists themselves. Expected: no name is both given an own key and named by a default, because an own
  // `undefined` would overwrite the default.
  it('give no own key to a name a default holds', () => {
    const pairs: ReadonlyArray<readonly [readonly string[], readonly string[]]> = [
      [CORS_OWN_NAMES, CORS_DEFAULTED_NAMES],
      [SERVER_OWN_NAMES, SERVER_DEFAULTED_NAMES],
      [COOKIE_OWN_NAMES, COOKIE_DEFAULTED_NAMES],
      [DEFLATE_OWN_NAMES, DEFLATE_SET_NAMES.filter((name) => name === 'threshold')]
    ]

    for (const [own, defaulted] of pairs) {
      expect(own.filter((name) => defaulted.includes(name))).toStrictEqual([])
    }
  })

  // Scenario: the scan itself, on text it should read names from. Expected: property and optional access, bracket
  // access, `in`, destructuring and an alias are all seen, so a version that reads a name in one of those forms is caught.
  it('sees a name read in each of the forms', () => {
    const directory = mkdtempSync(join(tmpdir(), 'names-'))
    writeFileSync(
      join(directory, 'a.js'),
      [
        'const alias = this.opts',
        'a(opts.plain, opts?.optional, opts["bracket"], "membership" in opts)',
        'const { destructured, renamed: other, ...rest } = opts',
        'b(alias.viaAlias)',
        '// opts.inComment'
      ].join('\n')
    )

    expect([...namesRead(directory, ['opts'])].sort()).toStrictEqual(
      ['bracket', 'destructured', 'membership', 'optional', 'plain', 'renamed', 'viaAlias'].sort()
    )
  })
})

describe('the keys the WebSocket server accepts on Object.prototype', () => {
  /** This realm's root prototype, and the one Node's own classes end in, which differ under a test runner. */
  const roots: object[] = [
    ...new Set<object>([Object.prototype, Object.getPrototypeOf(EventEmitter.prototype) as object])
  ]

  // Scenario: the runtime this suite runs in. Expected: every name `Object.prototype` holds is in the standard set, so a
  // clean process is never refused; a new runtime that adds a name fails here, and the set is extended on purpose.
  it('hold exactly the names this runtime puts on Object.prototype, in every root', () => {
    for (const root of roots) {
      const extra = Object.getOwnPropertyNames(root).filter(
        (name) => !(STANDARD_OBJECT_PROTOTYPE_NAMES as readonly string[]).includes(name)
      )
      expect(extra).toStrictEqual([])
    }
  })

  // Scenario: nothing planted, then keys planted one at a time. Expected: none counts, then each key counts once, and a key
  // taken away stops counting.
  it('count the keys outside the standard set', () => {
    const root = Object.prototype as unknown as Record<string, unknown>

    expect(plantedKeyCount()).toBe(0)
    Object.defineProperty(Object.prototype, 'zzOne', { value: 1, configurable: true })
    Object.defineProperty(Object.prototype, 'zzTwo', { value: 2, configurable: true })
    try {
      expect(plantedKeyCount()).toBe(2)
    } finally {
      delete root.zzOne
      delete root.zzTwo
    }
    expect(plantedKeyCount()).toBe(0)
  })

  /** Runs `run` with the descriptor of `name` on `Object.prototype` replaced, and puts the original back. */
  const withDescriptor = <T>(
    name: string,
    descriptor: PropertyDescriptor | undefined,
    run: () => T
  ): T => {
    const before = Object.getOwnPropertyDescriptor(Object.prototype, name)
    if (descriptor === undefined)
      delete (Object.prototype as unknown as Record<string, unknown>)[name]
    else Object.defineProperty(Object.prototype, name, descriptor)
    try {
      return run()
    } finally {
      Object.defineProperty(Object.prototype, name, before as PropertyDescriptor)
    }
  }

  // Scenario: a standard name given another value, which engine.io reads through (`hasOwnProperty = 1` ended the process on the
  // next request). Expected: it counts as planted, once, and stops counting when the original is back.
  it.each(['hasOwnProperty', 'toString', 'constructor', 'valueOf', 'isPrototypeOf'])(
    'count a standard name that was overwritten: %s',
    (name) => {
      const before = Object.getOwnPropertyDescriptor(Object.prototype, name) as PropertyDescriptor

      expect(withDescriptor(name, { ...before, value: 1 }, plantedKeyCount)).toBe(1)
      expect(plantedKeyCount()).toBe(0)
    }
  )

  // Scenario: a standard name whose descriptor changed without a new value: made read-only, hidden from enumeration, made
  // an accessor, or removed. Expected: each counts.
  it.each([
    ['made read-only', (d: PropertyDescriptor) => ({ ...d, writable: false })],
    ['made enumerable', (d: PropertyDescriptor) => ({ ...d, enumerable: true })],
    ['made an accessor', () => ({ get: () => 1, configurable: true })],
    ['removed', () => undefined]
  ])('count a standard name that was %s', (_what, change) => {
    const before = Object.getOwnPropertyDescriptor(
      Object.prototype,
      'propertyIsEnumerable'
    ) as PropertyDescriptor

    expect(withDescriptor('propertyIsEnumerable', change(before), plantedKeyCount)).toBe(1)
    expect(plantedKeyCount()).toBe(0)
  })

  // Scenario: a standard name set again to the same function. Expected: not counted, since nothing differs.
  it('does not count a standard name set to what it already was', () => {
    const before = Object.getOwnPropertyDescriptor(
      Object.prototype,
      'toString'
    ) as PropertyDescriptor

    expect(withDescriptor('toString', { ...before }, plantedKeyCount)).toBe(0)
  })

  // Scenario: the refusal's text. Expected: it says how many, in the singular and the plural, and nothing else.
  it.each([
    [
      1,
      '1 change to Object.prototype or to a built-in the library calls found: the WebSocket server does not run while it is there'
    ],
    [
      3,
      '3 changes to Object.prototype or to a built-in the library calls found: the WebSocket server does not run while they are there'
    ]
  ])('say %p planted keys without naming them', (count, text) => {
    expect(plantedKeyMessage(count)).toBe(text)
  })
})

describe('corsWithOwnNames and serverOptionsWithOwnNames', () => {
  // Scenario: a cors block with some names set. Expected: every name with no default is an own key, holding the block's
  // value or `undefined`, in an object with no prototype.
  it('give each name an own key and keep what the block holds', () => {
    const cors = corsWithOwnNames({ origin: ['https://a.example'], credentials: true }) as Record<
      string,
      unknown
    >

    expect(Object.getPrototypeOf(cors)).toBeNull()
    expect(Object.keys(cors).sort()).toStrictEqual([...CORS_OWN_NAMES, 'origin'].sort())
    expect(cors.credentials).toBe(true)
    expect(cors.origin).toStrictEqual(['https://a.example'])
    expect(cors.maxAge).toBeUndefined()
  })

  // Scenario: `true`, which `cors` reads as its defaults. Expected: a block with the keys and nothing else.
  it('turns true into a block with only the keys', () => {
    const cors = corsWithOwnNames(true) as Record<string, unknown>

    expect(Object.getPrototypeOf(cors)).toBeNull()
    expect(Object.keys(cors).sort()).toStrictEqual([...CORS_OWN_NAMES].sort())
  })

  // Scenario: a value that is not a block. Expected: returned as it is.
  it.each([[undefined], [null], [false], ['*']])('returns %p as it is', (value) => {
    expect(corsWithOwnNames(value)).toBe(value)
  })

  // Scenario: a function that answers per request. Expected: what it answers is given the keys, an error and a
  // non-object answer pass through, and the function is given the request it was asked.
  it('wraps a function so that what it answers has the keys', () => {
    const asked: unknown[] = []
    const delegate = (
      request: unknown,
      done: (error: unknown, options?: unknown) => void
    ): void => {
      asked.push(request)
      done(null, { origin: ['https://a.example'] })
    }
    const answers: unknown[][] = []

    ;(corsWithOwnNames(delegate) as (request: unknown, done: (...args: unknown[]) => void) => void)(
      'request',
      (...args) => answers.push(args)
    )
    ;(
      corsWithOwnNames((_request: unknown, done: (error: unknown, options?: unknown) => void) =>
        done(new Error('refused'), false)
      ) as (request: unknown, done: (...args: unknown[]) => void) => void
    )('request', (...args) => answers.push(args))

    expect(asked).toStrictEqual(['request'])
    const [first, second] = answers as [unknown[], unknown[]]
    expect(first[0]).toBeNull()
    expect(Object.keys(first[1] as object).sort()).toStrictEqual(
      [...CORS_OWN_NAMES, 'origin'].sort()
    )
    expect((second[0] as Error).message).toBe('refused')
    expect(second[1]).toBe(false)
  })

  // Scenario: a cors block, server options, cookie, deflate and compression blocks that each carry an own `__proto__`
  // key (as JSON.parse makes it), and a cors function that answers one. Expected: the copy handed on has no such key,
  // and the merge `cors` and engine.io do (`assign`) leaves the target with its own prototype and no foreign names.
  it('hands on no own __proto__ key, so a merge cannot take a prototype from it', () => {
    const parsed = (text: string): Record<string, unknown> =>
      JSON.parse(`{"origin":"https://a.example","__proto__":{"methods":"FOREIGN"},${text}}`)
    const merged = (copy: unknown): Record<string, unknown> =>
      Object.assign({}, { origin: '*' }, copy as object)
    const clean = (target: Record<string, unknown>): void => {
      expect(Object.getPrototypeOf(target)).toBe(Object.prototype)
      expect(target.methods).toBeUndefined()
    }

    const cors = corsWithOwnNames(parsed('"credentials":true'))
    expect(Object.keys(cors as object)).not.toContain('__proto__')
    clean(merged(cors))

    const answers: unknown[][] = []
    ;(
      corsWithOwnNames((_request: unknown, done: (error: unknown, options?: unknown) => void) =>
        done(null, parsed('"credentials":true'))
      ) as (request: unknown, done: (...args: unknown[]) => void) => void
    )('request', (...args) => answers.push(args))
    clean(merged((answers[0] as unknown[])[1]))

    const server = serverOptionsWithOwnNames(
      JSON.parse(
        '{"pingTimeout":1,"__proto__":{"methods":"FOREIGN"},' +
          '"cookie":{"name":"c","__proto__":{"methods":"FOREIGN"}},' +
          '"perMessageDeflate":{"threshold":1,"__proto__":{"methods":"FOREIGN"}},' +
          '"httpCompression":{"threshold":1,"__proto__":{"methods":"FOREIGN"}}}'
      )
    )
    for (const part of [server, server.cookie, server.perMessageDeflate, server.httpCompression]) {
      expect(Object.keys(part as object)).not.toContain('__proto__')
      clean(merged(part))
    }
    expect(server.pingTimeout).toBe(1)
  })

  // Scenario: server options with some names set, and one the lists do not hold. Expected: the same, without losing the
  // one that is not listed.
  it('give the server options an own key for each name and keep the rest', () => {
    const options = serverOptionsWithOwnNames({ path: '/rt', pingInterval: 1, extra: true })

    expect(Object.getPrototypeOf(options)).toBeNull()
    expect(options.path).toBe('/rt')
    expect(options.pingInterval).toBe(1)
    expect(options.extra).toBe(true)
    for (const name of SERVER_OWN_NAMES) expect(Object.hasOwn(options, name)).toBe(true)
  })

  // Scenario: the cookie, per-message deflate and compression options, set to an object, to `true`, to `false` and not
  // set. Expected: an object or `true` becomes an object with the keys, `false` stays, and compression that was not set
  // is engine.io's own default stated with the keys.
  it.each([
    ['cookie', COOKIE_OWN_NAMES],
    ['perMessageDeflate', DEFLATE_OWN_NAMES],
    ['httpCompression', COMPRESSION_OWN_NAMES]
  ])('give the %s option the keys of the package that reads it', (key, names) => {
    const own = (value: unknown): Record<string, unknown> =>
      serverOptionsWithOwnNames({ [key]: value })[key] as Record<string, unknown>

    expect(Object.keys(own({ marker: 1 })).sort()).toStrictEqual([...names, 'marker'].sort())
    expect(Object.getPrototypeOf(own(true))).toBeNull()
    for (const name of names) expect(Object.hasOwn(own(true), name)).toBe(true)
    expect(serverOptionsWithOwnNames({ [key]: false })[key]).toBe(false)
  })

  it('states the default compression, with the keys, when none is set', () => {
    const compression = serverOptionsWithOwnNames({}).httpCompression as Record<string, unknown>

    expect(compression.threshold).toBe(1024)
    expect(Object.getPrototypeOf(compression)).toBeNull()
    for (const name of COMPRESSION_OWN_NAMES) expect(Object.hasOwn(compression, name)).toBe(true)
  })

  it.each(['cookie', 'perMessageDeflate'])('leaves %s unset as it is', (key) => {
    expect(serverOptionsWithOwnNames({})[key]).toBeUndefined()
  })
})

describe('what the packet guard relies on in engine.io', () => {
  const engineSource = (file: string): string =>
    readFileSync(join(engineIoDir, 'build', file), 'utf8')

  // Scenario: the installed engine.io. Expected: it keeps the three things the guard uses, so that an upgrade within the
  // supported range that changes one fails here and not in a deployment: a `middlewares` array that every request and
  // upgrade is run through one after another, in the array's order, a `packet` event emitted before the packet type is switched on, and a packet type `noop` that
  // no case handles, while the `message` case is the one that passes `data` on.
  it('keeps the middlewares array, the packet event before the switch, and an unhandled noop', () => {
    const server = engineSource('server.js')
    const socket = engineSource('socket.js')
    const onPacket = socket.slice(socket.indexOf('onPacket(packet) {'))
    const handler = onPacket.slice(0, onPacket.indexOf('\n    }\n'))

    expect(server).toContain('this.middlewares = [];')
    expect(server).toContain('for (const middleware of this.middlewares) {')
    expect(server).toContain('chain = chain.then(() => runMiddleware(middleware, req, res));')
    expect(handler.indexOf('this.emit("packet", packet);')).toBeGreaterThan(-1)
    expect(handler.indexOf('this.emit("packet", packet);')).toBeLessThan(
      handler.indexOf('switch (packet.type) {')
    )
    expect(handler).not.toContain('case "noop"')
    expect(handler).toMatch(/case "message":\s+this\.emit\("data", packet\.data\)/)
  })
})

describe('the own keys the shadows give', () => {
  // Scenario: the list a server is shadowed with. Expected: these three names. socket.io sets two of them itself on the
  // servers the other cases build, and the cases below follow whatever the list holds, so only this one sees a lost name.
  it('lists the names a server is shadowed with', () => {
    expect(SERVER_INSTANCE_NAMES).toStrictEqual(['_corsMiddleware', '_serveClient', 'httpServer'])
  })

  // Scenario: an empty object is given its own keys. Expected: exactly the names, and no other (a loop that read one past
  // the list would define a key named undefined).
  it.each([
    ['a server', shadowServerInstance, SERVER_INSTANCE_NAMES],
    ['a socket', shadowSocket, SOCKET_LAZY_NAMES]
  ])('gives %s exactly its names', (_what, shadow, names) => {
    const target = {}

    shadow(target)

    expect(Object.getOwnPropertyNames(target).sort()).toStrictEqual([...names].sort())
  })

  // Scenario: an object already holds each name as its own, with a value. Expected: the values stay, because a name the
  // target holds is not defined again.
  it.each([
    ['a server', shadowServerInstance, SERVER_INSTANCE_NAMES],
    ['a socket', shadowSocket, SOCKET_LAZY_NAMES]
  ])('leaves a name %s already holds as it is', (_what, shadow, names) => {
    const target = Object.fromEntries(names.map((name) => [name, 7]))

    shadow(target)

    expect(Object.values(target)).toStrictEqual(names.map(() => 7))
  })
})

describe('shadowDecoder', () => {
  // Scenario: a server whose parser has a Decoder class. Expected: the server gets a subclass whose instances hold the two
  // names as their own, and the class the parser module exports, with its prototype, is not touched.
  it('replaces the decoder with a subclass and leaves the original alone', () => {
    class Decoder {}
    const parser = { Decoder, Encoder: class {} }
    const server: { _parser?: typeof parser } = { _parser: parser }

    shadowDecoder(server)

    const Replaced = server._parser?.Decoder as new () => object
    expect(Replaced).not.toBe(Decoder)
    expect(Object.getPrototypeOf(Replaced)).toBe(Decoder)
    expect(server._parser?.Encoder).toBe(parser.Encoder)
    expect(new Replaced()).toBeInstanceOf(Decoder)
    expect(Object.hasOwn(new Replaced(), 'reconstructor')).toBe(true)
    expect(Object.hasOwn(new Replaced(), '_callbacks')).toBe(true)
    expect(Object.getOwnPropertyNames(Decoder.prototype)).toStrictEqual(['constructor'])
  })

  // Scenario: a server with no parser, or a parser with no Decoder. Expected: nothing is changed and nothing throws.
  it.each([{}, { _parser: {} }])('leaves %p as it is', (server) => {
    const before = { ...server }

    expect(() => shadowDecoder(server)).not.toThrow()
    expect(server).toStrictEqual(before)
  })
})

describe('placeFirst', () => {
  // Scenario: a list, and a list that ignores what is written to it. Expected: the item ends up first and the answer is
  // yes; where it does not, the answer is no, read by index and not assumed, and what was in the list stays after it.
  it('puts an item first, and says whether it is', () => {
    const list: unknown[] = ['a', 'b']
    const ignoring = new Proxy<unknown[]>(['a'], { set: () => true })

    expect(placeFirst(list, 'x')).toBe(true)
    expect(list).toStrictEqual(['x', 'a', 'b'])
    expect(placeFirst(ignoring, 'x')).toBe(false)
  })
})

describe('a symbol key planted on Object.prototype', () => {
  const JEST_KEY = '$$jest-protect-from-deletion'

  /** Plants `key` on the root prototype with the given enumerability, counts, and puts everything back. */
  function countWith(key: symbol, enumerable: boolean): number {
    Object.defineProperty(Object.prototype, key, {
      value: true,
      configurable: true,
      enumerable,
      writable: true
    })
    try {
      return plantedKeyCount()
    } finally {
      Reflect.deleteProperty(Object.prototype, key)
    }
  }

  // Scenario: Jest itself puts a registered symbol on the root prototype of every test, not enumerable. Expected: it is the
  // one symbol that is not counted, or every host's Jest suite would be refused.
  it('does not count the registered symbol Jest puts there, while it is not enumerable', () => {
    const present = Object.getOwnPropertySymbols(Object.prototype).includes(Symbol.for(JEST_KEY))

    expect([present, plantedKeyCount()]).toStrictEqual([true, 0])
  })

  // Scenario: another symbol is planted, whatever its enumerability. Expected: counted.
  it.each([
    ['a registered symbol under another key', Symbol.for('zz-other-registered-key'), false],
    ['an unregistered symbol with the description Jest uses', Symbol(JEST_KEY), false],
    ['a registered symbol under another key, enumerable', Symbol.for('zz-other-enumerable'), true]
  ])('counts %s', (_name, key, enumerable) => {
    expect(countWith(key, enumerable)).toBe(1)
  })

  // Scenario: the registered Jest symbol, but enumerable. Expected: counted: the exemption is for it as it is, not for its name.
  it('counts the registered symbol Jest uses once it is enumerable', () => {
    const key = Symbol.for(JEST_KEY)
    const original = Object.getOwnPropertyDescriptor(Object.prototype, key) as PropertyDescriptor
    Object.defineProperty(Object.prototype, key, { ...original, enumerable: true })
    let count = -1
    try {
      count = plantedKeyCount()
    } finally {
      Object.defineProperty(Object.prototype, key, original)
    }

    expect(count).toBe(1)
  })

  // Scenario: Symbol.iterator is planted, which `Array.from` and iteration over a plain object would use. Expected: counted.
  it('counts a planted Symbol.iterator', () => {
    expect(countWith(Symbol.iterator, true)).toBe(1)
    expect(countWith(Symbol.iterator, false)).toBe(1)
  })
})
