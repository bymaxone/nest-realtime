/**
 * @fileoverview An address with the part that names one host replaced.
 * @layer utils
 */
import { isIPv4, isIPv6 } from 'node:net'

/** The groups of an IPv6 address that are kept. */
const KEPT_GROUPS = 4

/** The last part of a dotted quad, replaced. */
function maskIPv4(address: string): string {
  return `${address.slice(0, address.lastIndexOf('.'))}.x`
}

/** The groups written in one side of an IPv6 address. */
function split(side: string): string[] {
  return side === '' ? [] : side.split(':')
}

/** The eight groups of a valid IPv6 address, with `::` and a trailing dotted quad written out. */
function groupsOf(address: string): string[] {
  let text = address
  const last = text.slice(text.lastIndexOf(':') + 1)
  if (last.includes('.')) {
    const [a = 0, b = 0, c = 0, d = 0] = last.split('.').map(Number)
    const high = (a * 256 + b).toString(16)
    const low = (c * 256 + d).toString(16)
    text = `${text.slice(0, -last.length)}${high}:${low}`
  }
  const gap = text.indexOf('::')
  if (gap === -1) return split(text)
  const left = split(text.slice(0, gap))
  const right = split(text.slice(gap + 2))
  return [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
}

/**
 * Mask an address: IPv4 loses its last part, IPv6 its last four groups, and an IPv4-mapped IPv6
 * address is masked as the IPv4 address it carries. Anything that is not an address answers `''`,
 * so that text a proxy header carried is never passed on.
 *
 * @param address - The address recorded for the connection.
 */
export function maskIp(address: string): string {
  const bare = address.replace(/%.*/s, '')
  if (isIPv4(bare)) return maskIPv4(bare)
  if (!isIPv6(bare)) return ''
  const groups = groupsOf(bare).map((group) => Number.parseInt(group, 16))
  const isMapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
  if (isMapped) {
    const [high = 0, low = 0] = groups.slice(6)
    // The last octet is replaced by `x`, so it is not computed; `high` and `low` are 16-bit groups.
    return `${Math.floor(high / 256)}.${high % 256}.${Math.floor(low / 256)}.x`
  }
  const kept = groups.slice(0, KEPT_GROUPS).map((group) => group.toString(16))
  return [...kept, 'x', 'x', 'x', 'x'].join(':')
}
