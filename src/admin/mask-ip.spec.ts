/**
 * @fileoverview Unit tests for address masking.
 * @layer utils
 */
import { maskIp } from './mask-ip'

describe('maskIp', () => {
  // IPv4 keeps its network part; IPv6 keeps four groups; a mapped address is masked as IPv4.
  it.each([
    ['203.0.113.9', '203.0.113.x'],
    ['2001:db8:85a3:8d3:1319:8a2e:370:7348', '2001:db8:85a3:8d3:x:x:x:x'],
    ['2001:DB8::1', '2001:db8:0:0:x:x:x:x'],
    ['::1', '0:0:0:0:x:x:x:x'],
    ['::', '0:0:0:0:x:x:x:x'],
    ['fe80::1%en0', 'fe80:0:0:0:x:x:x:x'],
    ['2001:db8::', '2001:db8:0:0:x:x:x:x'],
    ['1:2:3::4:5', '1:2:3:0:x:x:x:x'],
    ['::ffff:203.0.113.9', '203.0.113.x'],
    ['::ffff:cb00:7109', '203.0.113.x'],
    ['0:0:0:0:0:ffff:203.0.113.9', '203.0.113.x'],
    ['64:ff9b::203.0.113.9', '64:ff9b:0:0:x:x:x:x'],
    ['1:2:3:4:5:6:203.0.113.9', '1:2:3:4:x:x:x:x'],
    ['::ffff:203.0.113.45', '203.0.113.x'],
    ['::ffff:10.20.30.40', '10.20.30.x'],
    ['1::3:4:5:6:7:8', '1:0:3:4:x:x:x:x'],
    ['1:0:0:0:0:ffff:203.0.113.9', '1:0:0:0:x:x:x:x'],
    ['::ffff:203.0.113.45%eth0', '203.0.113.x'],
    // Octets on both sides of 127, and the extremes, of a mapped address.
    ['::ffff:0.0.0.0', '0.0.0.x'],
    ['::ffff:127.255.1.2', '127.255.1.x'],
    ['::ffff:128.0.0.1', '128.0.0.x'],
    ['::ffff:192.168.255.254', '192.168.255.x'],
    ['::ffff:255.255.255.255', '255.255.255.x']
  ])('masks %s as %s', (address, masked) => {
    expect(maskIp(address)).toBe(masked)
  })

  // A proxy header is text: what is not an address is never passed on.
  it.each(['', 'unknown', '203.0.113.9, 10.0.0.1', '999.1.1.1', 'host.example'])(
    'answers nothing for %p',
    (address) => {
      expect(maskIp(address)).toBe('')
    }
  )
})
