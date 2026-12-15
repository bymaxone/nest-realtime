/**
 * @fileoverview Pins how the package version reaches the contribution.
 * @layer composition
 *
 * The build's replacement when it exists, `0.0.0` when it does not. Loads the module afresh per case.
 */
describe('PACKAGE_VERSION', () => {
  afterEach(() => {
    delete (globalThis as { __PACKAGE_VERSION__?: unknown }).__PACKAGE_VERSION__
    jest.resetModules()
  })

  // Without the build's replacement the name is not defined.
  it('is 0.0.0 when the build did not replace the name', async () => {
    const { PACKAGE_VERSION } = await import('./package-version')
    expect(PACKAGE_VERSION).toBe('0.0.0')
  })

  // With it, the string wins; a non-string never does.
  it('is the replaced string when the build defined it', async () => {
    ;(globalThis as { __PACKAGE_VERSION__?: unknown }).__PACKAGE_VERSION__ = '4.5.6'
    jest.resetModules()
    const { PACKAGE_VERSION } = await import('./package-version')
    expect(PACKAGE_VERSION).toBe('4.5.6')
  })

  it('ignores a value that is not a string', async () => {
    ;(globalThis as { __PACKAGE_VERSION__?: unknown }).__PACKAGE_VERSION__ = 7
    jest.resetModules()
    const { PACKAGE_VERSION } = await import('./package-version')
    expect(PACKAGE_VERSION).toBe('0.0.0')
  })
})
