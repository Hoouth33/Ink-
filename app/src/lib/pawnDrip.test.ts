import { describe, expect, it } from 'vitest'
import { allocationsFor, parseAllocations, vestedAmount } from './pawnDrip'

const ALICE = '0x1111111111111111111111111111111111111111'
const BOB = '0x2222222222222222222222222222222222222222'
const PROOF = ['0x' + 'ab'.repeat(32), '0x' + 'cd'.repeat(32)]

describe('parseAllocations', () => {
  it('parses a published allocation file', () => {
    const parsed = parseAllocations({
      epochs: [
        {
          epochId: 0,
          allocations: [
            { account: ALICE, amount: '400000000000000000000000', proof: PROOF },
            { account: BOB, amount: '300000000000000000000000', proof: [] },
          ],
        },
        { epochId: '1', allocations: [{ account: ALICE, amount: '1000', proof: PROOF }] },
      ],
    })
    expect(parsed).toHaveLength(3)
    expect(parsed[0].epochId).toBe(0n)
    expect(parsed[0].amount).toBe(400_000n * 10n ** 18n)
    expect(parsed[0].proof).toEqual(PROOF)
    expect(parsed[2].epochId).toBe(1n)
  })

  it('skips malformed entries instead of guessing', () => {
    const parsed = parseAllocations({
      epochs: [
        {
          epochId: 0,
          allocations: [
            { account: 'not-an-address', amount: '1000', proof: PROOF },
            { account: ALICE, amount: '1.5', proof: PROOF },
            { account: ALICE, amount: '0', proof: PROOF },
            { account: ALICE, amount: '1000', proof: ['0x1234'] },
            { account: ALICE, amount: '1000' },
            null,
            { account: BOB, amount: '2000', proof: PROOF },
          ],
        },
        { epochId: -1, allocations: [{ account: ALICE, amount: '1000', proof: PROOF }] },
        'nonsense',
      ],
    })
    expect(parsed).toHaveLength(1)
    expect(parsed[0].account.toLowerCase()).toBe(BOB)
  })

  it('returns nothing for a malformed document', () => {
    expect(parseAllocations(null)).toEqual([])
    expect(parseAllocations({})).toEqual([])
    expect(parseAllocations({ epochs: 'no' })).toEqual([])
  })
})

describe('allocationsFor', () => {
  it('keeps one wallet, oldest epoch first', () => {
    const parsed = parseAllocations({
      epochs: [
        { epochId: 2, allocations: [{ account: ALICE, amount: '3', proof: [] }] },
        { epochId: 0, allocations: [{ account: BOB, amount: '9', proof: [] }, { account: ALICE, amount: '1', proof: [] }] },
      ],
    })
    const mine = allocationsFor(parsed, ALICE as `0x${string}`)
    expect(mine.map((a) => a.epochId)).toEqual([0n, 2n])
  })
})

describe('vestedAmount', () => {
  const start = 1_000_000n
  const duration = 90n * 24n * 3600n
  const amount = 900_000n * 10n ** 18n

  it('is zero at and before the start', () => {
    expect(vestedAmount(amount, start, duration, start - 1n)).toBe(0n)
    expect(vestedAmount(amount, start, duration, start)).toBe(0n)
  })

  it('vests linearly and completes exactly', () => {
    expect(vestedAmount(amount, start, duration, start + duration / 3n)).toBe(amount / 3n)
    expect(vestedAmount(amount, start, duration, start + duration)).toBe(amount)
    expect(vestedAmount(amount, start, duration, start + duration * 10n)).toBe(amount)
  })
})
