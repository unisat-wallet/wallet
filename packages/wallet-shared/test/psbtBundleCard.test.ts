import { describe, expect, it } from 'vitest'

import { type PsbtLocalInfo, type PsbtSigningDetails, type Risk, RiskType } from '../src/types'
import {
  createPsbtBundleCard,
  createPsbtBundleCards,
  isRefusedCard,
} from '../src/utils/psbtBundleCard'

const BTC = 100_000_000
const ALL = 0x01
const ALL_ANYONECANPAY = 0x81
const SINGLE_ANYONECANPAY = 0x83

const TAPROOT = 'bc1p-user'
const SEGWIT = 'bc1q-user'
const SELLER = 'bc1p-seller'

type Input = PsbtSigningDetails['inputs'][number]

const input = (changes: Partial<Input> = {}): Input => ({
  txid: 'a'.repeat(64),
  vout: 0,
  value: 546,
  sighashType: undefined,
  isToSign: true,
  isMine: changes.isToSign ?? true,
  address: (changes.isMine ?? changes.isToSign ?? true) ? TAPROOT : SELLER,
  ...changes,
})
const own = (value: number, address = TAPROOT) => ({ script: 'own', address, value, isMine: true })
const foreign = (value: number, script = 'foreign') => ({
  script,
  address: `bc1q-${script}`,
  value,
  isMine: false,
})
const createInfo = (inputs: Input[], outputs: PsbtSigningDetails['outputs']) =>
  ({ parseError: false, signingDetails: { inputs, outputs } }) as PsbtLocalInfo

const art = (id: string, inscriptionNumber?: number) => ({ inscriptionId: id, inscriptionNumber })
const rune = (amount: string, name = 'RUNE') => ({
  runeid: '840000:3',
  spacedRune: name,
  amount,
  divisibility: 2,
})
const risk = (type: RiskType, level: Risk['level']): Risk => ({ type, level, title: '', desc: '' })

/** An answer that agrees with the PSBT and finds nothing */
function createAnswer(info: PsbtLocalInfo): any {
  const { inputs, outputs } = info.signingDetails!
  return {
    inputInfos: inputs.map(({ txid, vout, value, address }) => ({
      txid,
      vout,
      address,
      value,
      inscriptions: [],
      runes: [],
      alkanes: [],
    })),
    outputInfos: outputs.map(({ value, address }) => ({ value, address, inscriptions: [] })),
    inscriptions: {},
    risks: [],
    isScammer: false,
  }
}
const cardOf = (
  inputs: Input[],
  outputs: PsbtSigningDetails['outputs'],
  change?: (a: any) => void
) => {
  const info = createInfo(inputs, outputs)
  const answer = createAnswer(info)
  change?.(answer)
  return createPsbtBundleCard(info, answer)
}

describe('BTC of one transaction', () => {
  it.each<[string, Input[], PsbtSigningDetails['outputs'], number | null]>([
    [
      'a listing pays its price, net',
      [input({ sighashType: SINGLE_ANYONECANPAY })],
      [own(50_546)],
      50_000,
    ],
    ['a transfer to someone else', [input({ value: BTC + 200 })], [foreign(BTC)], -BTC - 200],
    ['a self-transfer costs its fee', [input({ value: 1_000 })], [own(800)], -200],
    ['an even exchange', [input()], [own(546)], 0],
    [
      'every input signed with DEFAULT or ALL',
      [input({ sighashType: 0 }), input({ sighashType: ALL, value: 1_000 })],
      [own(900), foreign(500)],
      -646,
    ],
    [
      'only the output next to a SINGLE|ANYONECANPAY input counts',
      [input({ isToSign: false }), input({ sighashType: SINGLE_ANYONECANPAY })],
      [own(BTC), foreign(9_000), own(BTC)],
      -546,
    ],
    [
      'a SINGLE|ANYONECANPAY input without an output',
      [input({ sighashType: SINGLE_ANYONECANPAY })],
      [],
      null,
    ],
    [
      'two SINGLE|ANYONECANPAY inputs',
      [input({ sighashType: SINGLE_ANYONECANPAY }), input({ sighashType: SINGLE_ANYONECANPAY })],
      [own(5_000), own(5_000)],
      null,
    ],
    [
      'a listing with ALL|ANYONECANPAY, whose Ordinal goes to someone else first',
      [input({ sighashType: ALL_ANYONECANPAY })],
      [foreign(546), own(50_000)],
      49_454,
    ],
    [
      'two ALL|ANYONECANPAY inputs',
      [input({ sighashType: ALL_ANYONECANPAY }), input({ sighashType: ALL_ANYONECANPAY })],
      [own(5_000)],
      null,
    ],
    ['SINGLE', [input({ sighashType: 0x03 })], [own(5_000)], null],
    ['an undefined type', [input({ sighashType: 0x41 })], [own(5_000)], null],
    ['nothing to sign', [input({ isToSign: false })], [own(9_000)], null],
    ['no inputs', [], [own(9_000)], null],
  ])('%s', (_, inputs, outputs, btcChange) => {
    expect(cardOf(inputs, outputs)).toMatchObject({ isChecked: true, btcChange })
  })

  it('is unknown on two cards that each sign one half of a transaction', () => {
    const halves = [0, 1].map(signed =>
      cardOf(
        [0, 1].map(vout => input({ vout, value: BTC, isToSign: vout === signed, isMine: true })),
        [own(BTC), foreign(BTC)]
      )
    )
    expect(halves.map(card => card.btcChange)).toEqual([null, null])
  })

  it('is unknown on two cards that give different values for the same inputs', () => {
    const cards = [0, 1].map(low =>
      cardOf(
        [0, 1].map(vout =>
          input({
            vout,
            value: vout === low ? 1_000 : BTC,
            address: SEGWIT,
            isToSign: vout !== low,
          })
        ),
        [own(BTC, SEGWIT)]
      )
    )
    const signedTogether = [0, 1].map(low =>
      cardOf(
        [0, 1].map(vout => input({ vout, value: vout === low ? 1_000 : BTC, address: SEGWIT })),
        [own(BTC, SEGWIT)]
      )
    )
    for (const card of [...cards, ...signedTogether]) {
      expect(card).toMatchObject({ isChecked: true, btcChange: null })
    }
  })

  it.each<[string, boolean, boolean]>([
    // The address, and whether an amount shows for one input and for two
    [TAPROOT, true, true],
    ['tb1p-user', true, true],
    [SEGWIT, true, false],
    ['tb1q-user', true, false],
    ['3-user', true, false],
    ['2-user', true, false],
    ['1-user', false, false],
    ['m-user', false, false],
    ['', false, false],
  ])('needs signatures that prove the values: %s', (address, isOneShown, areTwoShown) => {
    const coins = [0, 1].map(vout => input({ vout, address, value: 1_000 }))
    const outputs = [own(800, address)]
    const amountOf = (inputs: Input[]) => cardOf(inputs, outputs).btcChange
    expect(amountOf(coins.slice(1))).toBe(isOneShown ? -200 : null)
    expect(amountOf(coins)).toBe(areTwoShown ? -1_200 : null)
    const offer = input({ address, sighashType: ALL_ANYONECANPAY })
    expect(amountOf([offer])).toBe(isOneShown ? 254 : null)
  })

  it('is unknown when only one of two signatures proves the values', () => {
    const coins = [TAPROOT, SEGWIT].map((address, vout) => input({ vout, address }))
    expect(cardOf(coins, [own(800)])).toMatchObject({ isChecked: true, btcChange: null })
  })

  it('is unknown for a script of others', () => {
    const escrow = input({ isMine: false, address: '3-escrow' })
    expect(cardOf([escrow], [own(500)])).toMatchObject({ isChecked: true, btcChange: null })
  })
})

describe('BTC of a transaction with inputs of someone else', () => {
  const purchase = (
    user: string,
    changes: { coin?: Partial<Input>; seller?: Partial<Input> } = {}
  ) =>
    [
      [
        input({ value: 60_000, address: user, ...changes.coin }),
        input({ vout: 1, isToSign: false, ...changes.seller }),
      ],
      [own(546, user), foreign(50_000), own(9_000, user)],
    ] as const
  const amount = (args: ReturnType<typeof purchase>, change?: (answer: any) => void) => {
    const card = cardOf([...args[0]], [...args[1]], change)
    expect(card.isChecked).toBe(true)
    return card.btcChange
  }

  it.each([TAPROOT, 'tb1p-user'])('is the price for the Taproot address %s', user => {
    expect(amount(purchase(user))).toBe(546 + 9_000 - 60_000)
    expect(amount(purchase(user, { coin: { sighashType: ALL } }))).toBe(546 + 9_000 - 60_000)
    expect(amount(purchase(user, { seller: { address: '3-seller' } }))).toBe(546 + 9_000 - 60_000)
  })

  it.each([SEGWIT, 'tb1q-user', '3-user', '1-user'])('is unknown for the address %s', user => {
    expect(amount(purchase(user))).toBeNull()
  })

  it.each<[string, Parameters<typeof purchase>[1]]>([
    ['the user does not sign one of their own coins', { seller: { isMine: true } }],
    ['nobody is known to own another coin', { seller: { address: '' } }],
    ['the signed coin is in a shared escrow', { coin: { isMine: false, address: 'bc1p-escrow' } }],
    ['the other outputs can change', { coin: { sighashType: 0x03 } }],
  ])('is unknown when %s', (_, changes) => {
    expect(amount(purchase(TAPROOT, changes))).toBeNull()
  })

  it('is unknown when two signatures let others add inputs', () => {
    const coins = [0, 2].map(vout => input({ vout, sighashType: ALL_ANYONECANPAY }))
    const seller = input({ vout: 1, isToSign: false })
    expect(cardOf([...coins, seller], [own(9_000)])).toMatchObject({ btcChange: null })
  })

  it.each([0, 1])('is unknown when the answer has no or another address for input %s', index => {
    for (const address of [undefined, '', 'bc1q-another']) {
      expect(
        amount(purchase(TAPROOT), answer => (answer.inputInfos[index].address = address))
      ).toBeNull()
    }
  })

  it('is unknown when an inscription has another owner or none', () => {
    const withOwner = (address?: string) =>
      amount(purchase(TAPROOT), answer => {
        answer.inputInfos[1].inscriptions = [art('art', 7)]
        answer.inscriptions = { art: { address } }
      })
    expect(withOwner(SELLER)).toBe(546 + 9_000 - 60_000)
    expect(withOwner(TAPROOT)).toBeNull()
    expect(withOwner(undefined)).toBeNull()
  })

  it('is unknown when the answer does not say which inscriptions an input holds', () => {
    expect(amount(purchase(TAPROOT), answer => delete answer.inputInfos[1].inscriptions)).toBeNull()
  })

  it('needs no owner when the user signs every input', () => {
    const escrow = input({ isMine: false, address: 'bc1p-escrow' })
    expect(cardOf([escrow], [own(500)], a => delete a.inputInfos[0].address)).toMatchObject({
      btcChange: -46,
    })
  })
})

describe('BTC of a signed coin on another address', () => {
  const ESCROW = 'bc1p-escrow'
  const elsewhere = (changes: Partial<Input>) =>
    input({ value: 10_000, isMine: false, address: 'bc1q-other', ...changes })
  const amountOf = (inputs: Input[], outputs: PsbtSigningDetails['outputs']) => {
    const card = cardOf(inputs, outputs)
    expect(card.isChecked).toBe(true)
    return card.btcChange
  }

  it.each([undefined, ALL, ALL_ANYONECANPAY, SINGLE_ANYONECANPAY])(
    'is unknown when an output pays another address too, with sighash type %s',
    sighashType => {
      const outputs = [foreign(9_800, 'other')]
      expect(amountOf([elsewhere({ sighashType })], outputs)).toBeNull()
      expect(amountOf([input({ value: 10_000, sighashType })], outputs)).toBe(-10_000)
    }
  )

  it('is unknown when only one of the signed coins and outputs is on another address', () => {
    const coins = [input(), elsewhere({ vout: 1, address: ESCROW })]
    expect(amountOf(coins, [own(5_000), foreign(5_000)])).toBeNull()
    expect(amountOf(coins, [own(10_000)])).toBe(-546)
  })

  it('shows the sale from an escrow and the way back, which pay the user', () => {
    const escrow = { value: 546, address: ESCROW }
    const sale = elsewhere({ ...escrow, sighashType: SINGLE_ANYONECANPAY })
    // Only the output next to the signed input is agreed to.
    expect(amountOf([sale], [own(50_046), foreign(1_000)])).toBe(49_500)
    for (const sighashType of [undefined, ALL, ALL_ANYONECANPAY]) {
      expect(amountOf([elsewhere({ ...escrow, sighashType })], [own(546)])).toBe(0)
    }
  })
})

describe('BTC of offers in one bundle', () => {
  /** Signs one coin. Coins 0 and 1 are of the same transaction, coin 2 is of another one. */
  const offer = (coin: number, sighashType: number, ...outputs: PsbtSigningDetails['outputs']) =>
    createInfo(
      [input({ txid: String(coin >> 1).repeat(64), vout: coin % 2, sighashType })],
      outputs
    )
  const amountsOf = (...items: PsbtLocalInfo[]) =>
    createPsbtBundleCards(
      items,
      items.map(item => createAnswer(item))
    ).map(card => {
      expect(card.isChecked).toBe(true)
      return card.btcChange
    })

  it('shows listings at the same price when their first outputs differ', () => {
    const listings = [50_000, 50_000, 50_000, 60_000].map((price, n) =>
      offer(n, ALL_ANYONECANPAY, foreign(546, `escrow-${n}`), own(price))
    )
    expect(amountsOf(...listings)).toEqual([49_454, 49_454, 49_454, 59_454])
  })

  it.each([1, 2])('is unknown for coins 0 and %s when they ask for the same outputs', coin => {
    const outputs = [foreign(546), own(50_000)]
    expect(
      amountsOf(
        offer(0, ALL_ANYONECANPAY, ...outputs),
        offer(coin, ALL_ANYONECANPAY, ...outputs),
        offer(3, ALL_ANYONECANPAY, ...[...outputs].reverse()),
        offer(4, ALL_ANYONECANPAY, ...outputs, foreign(1))
      )
    ).toEqual([null, null, 49_454, 49_454])
  })

  it('is unknown for a SINGLE output that an ALL|ANYONECANPAY transaction also has', () => {
    const single = offer(0, SINGLE_ANYONECANPAY, own(50_000), foreign(1))
    const all = offer(1, ALL_ANYONECANPAY, foreign(546), own(50_000))
    expect(amountsOf(single, all)).toEqual([null, null])
    expect(amountsOf(all, single)).toEqual([null, null])
    // Only the output next to the signed input is agreed to.
    const other = offer(0, SINGLE_ANYONECANPAY, own(60_000), own(50_000))
    expect(amountsOf(other, all)).toEqual([59_454, 49_454])
  })

  // The other card's own amount is unknown, so it can't warn about the difference.
  it.each<[string, PsbtLocalInfo]>([
    [
      'gives two coins for the same outputs',
      createInfo(
        [BTC, 600].map((value, vout) => input({ vout, value, sighashType: ALL_ANYONECANPAY })),
        [foreign(546), own(BTC)]
      ),
    ],
    [
      'signs one coin with ALL in a transaction that also has the coin of the offer',
      createInfo(
        [input({ value: BTC }), input({ txid: '0'.repeat(64), isToSign: false, isMine: true })],
        [foreign(546), own(BTC)]
      ),
    ],
    [
      'gives two coins with SINGLE, one of them for an output of the offer',
      createInfo(
        [BTC, 600].map((value, vout) => input({ vout, value, sighashType: SINGLE_ANYONECANPAY })),
        [own(700), own(BTC)]
      ),
    ],
    [
      'gives a coin with SINGLE without ANYONECANPAY for an output of the offer',
      createInfo(
        [input({ value: BTC, sighashType: 0x03 }), input({ isToSign: false })],
        [own(BTC)]
      ),
    ],
  ])('is unknown when another card %s', (_, other) => {
    const listing = offer(0, ALL_ANYONECANPAY, foreign(546), own(BTC))
    expect(amountsOf(listing, other)).toEqual([null, null])
    expect(amountsOf(other, listing)).toEqual([null, null])
  })

  it('shows the price next to an ordinary payment', () => {
    const payment = (...outputs: PsbtSigningDetails['outputs']) =>
      createInfo([input({ value: BTC + 200 })], outputs)
    for (const type of [ALL_ANYONECANPAY, SINGLE_ANYONECANPAY]) {
      const listing = offer(0, type, own(50_546), foreign(546))
      expect(amountsOf(listing, payment(foreign(BTC)))).toEqual([50_000, -BTC - 200])
      expect(amountsOf(listing, payment(foreign(BTC - 9_000), own(9_000)))).toEqual([
        50_000,
        9_000 - BTC - 200,
      ])
    }
  })

  it('shows every sale of one Ordinal that is offered in different ways', () => {
    const toOne = offer(0, ALL_ANYONECANPAY, foreign(546, 'one'), own(50_000))
    const toAnother = offer(0, ALL_ANYONECANPAY, foreign(546, 'another'), own(50_000))
    // Moves the Ordinal to an escrow first. The sale and the way back spend that.
    const escrow = { txid: 'e'.repeat(64), value: 546 }
    const fees = input({ txid: 'f'.repeat(64), value: 9_000, isToSign: false })
    const move = createInfo(
      [input({ txid: '0'.repeat(64) }), fees],
      [foreign(546, 'escrow'), foreign(8_000)]
    )
    const sale = createInfo(
      [input({ ...escrow, sighashType: SINGLE_ANYONECANPAY })],
      [own(50_046)] // the price without the fee, and the sats of the Ordinal
    )
    const back = createInfo([input({ ...escrow, sighashType: ALL_ANYONECANPAY })], [own(546)])
    expect(amountsOf(toOne, toAnother, move, sale, back)).toEqual([49_454, 49_454, -546, 49_500, 0])
  })

  it('shows two SINGLE offers, which each need their own output', () => {
    const listing = (vout: number) => offer(vout, SINGLE_ANYONECANPAY, own(50_546))
    expect(amountsOf(listing(0), listing(1))).toEqual([50_000, 50_000])
  })

  it('shows both prices of a coin that is listed twice', () => {
    const listing = (sighashType: number, price: number) => offer(0, sighashType, own(price))
    expect(amountsOf(listing(ALL_ANYONECANPAY, 50_546), listing(ALL_ANYONECANPAY, 60_546))).toEqual(
      [50_000, 60_000]
    )
    expect(
      amountsOf(listing(ALL_ANYONECANPAY, 50_546), listing(SINGLE_ANYONECANPAY, 50_546))
    ).toEqual([50_000, 50_000])
  })

  it('is unknown on two cards that each sign one of two own inputs', () => {
    const half = (signed: number) =>
      createInfo(
        [0, 1].map(vout =>
          input({ vout, value: BTC, sighashType: ALL_ANYONECANPAY, isToSign: vout === signed })
        ),
        [own(BTC), foreign(BTC)]
      )
    expect(amountsOf(half(0), half(1))).toEqual([null, null])
  })
})

describe('assets of one transaction', () => {
  it('lists everything in the signed inputs, also when it comes back', () => {
    const { assets } = cardOf(
      [input(), input({ vout: 1 }), input({ vout: 2, isToSign: false })],
      [own(546)],
      answer => {
        answer.inscriptions = {
          coin: { ...art('coin', 8), brc20: { op: 'transfer', tick: 'ordi', amt: '12.5' } },
          deploy: { ...art('deploy', 9), brc20: { op: 'deploy', tick: 'ordi' } },
        }
        answer.inputInfos[0].inscriptions = [art('art', 7), art('coin', 8), art('deploy', 9)]
        answer.inputInfos[0].runes = [rune('100')]
        answer.inputInfos[1].runes = [rune('250')]
        answer.inputInfos[1].inscriptions = [art('0123456789')]
        answer.inputInfos[1].alkanes = [
          { alkaneid: '2:0', name: 'DIESEL', amount: '90071992547409931', divisibility: 8 },
        ]
        answer.inputInfos[2].inscriptions = [art('not-mine', 1)]
        answer.outputInfos[0].inscriptions = [art('art', 7)]
      }
    )
    expect(assets).toEqual([
      { type: 'inscription', id: 'art', name: '#7' },
      { type: 'brc20', id: 'coin', name: 'ordi', amount: '12.5' },
      { type: 'inscription', id: 'deploy', name: '#9' },
      { type: 'runes', id: '840000:3', name: 'RUNE', amount: '350', divisibility: 2 },
      { type: 'inscription', id: '0123456789', name: '#01234567' },
      { type: 'alkanes', id: '2:0', name: 'DIESEL', amount: '90071992547409931', divisibility: 8 },
    ])
  })

  it.each([
    ['cuts a long name', 'N'.repeat(31), `${'N'.repeat(30)}…`],
    ['keeps a name of 30 characters', '𝕏'.repeat(30), '𝕏'.repeat(30)],
    ['drops direction, control and invisible characters', 'A\u202EB\u0000C\n\u200BD\u2028', 'ABCD'],
  ])('%s', (_, name, shown) => {
    const { assets } = cardOf([input()], [], answer => {
      answer.inputInfos[0].runes = [rune('1', name)]
    })
    expect(assets[0]!.name).toBe(shown)
  })
})

describe('inscriptions that arrive', () => {
  const ART = { type: 'inscription', id: 'art', name: '#7' }
  /** Moves the Ordinal on the first sat of each input to its output: first in, first out. */
  const land = ({ inputInfos, outputInfos }: any) => {
    let start = 0
    for (const { value, inscriptions } of inputInfos) {
      let end = 0
      const output = outputInfos.find((info: any) => start < (end += info.value))
      output?.inscriptions.push(...inscriptions)
      start += value
    }
  }
  /** The user pays 50,000 sats for an Ordinal of the seller. */
  const buy = ({
    user = TAPROOT,
    coin = {},
    seller = {},
    outputs = [own(546, user), foreign(50_000), own(9_000, user)],
    owner = SELLER,
    change = () => undefined,
  }: {
    user?: string
    coin?: Partial<Input>
    seller?: Partial<Input>
    outputs?: PsbtSigningDetails['outputs']
    owner?: string
    change?: (answer: any) => void
  } = {}) =>
    cardOf(
      [
        input({ isToSign: false, ...seller }),
        input({ vout: 1, value: 60_000, address: user, ...coin }),
      ],
      outputs,
      answer => {
        answer.inputInfos[0].inscriptions = [art('art', 7)]
        answer.inscriptions = { art: { ...art('art', 7), address: owner } }
        land(answer)
        change(answer)
      }
    )
  const arrives = (options: Parameters<typeof buy>[0]) => {
    const card = buy(options)
    expect(card).toMatchObject({ isChecked: true, assets: [] })
    return card.receivedAssets
  }

  it.each([TAPROOT, 'tb1p-user'])('are listed for the address %s', user => {
    expect(arrives({ user })).toEqual([ART])
    expect(arrives({ user, coin: { sighashType: ALL } })).toEqual([ART])
  })

  it.each([SEGWIT, '3-user', '1-user'])('are not listed for the address %s', user => {
    expect(arrives({ user })).toEqual([])
  })

  it('are listed where the inputs before them put them, when that is proven', () => {
    const cardWith = (user: string, value: number, change?: (answer: any) => void) =>
      cardOf(
        [
          input({ value, isToSign: false }),
          input({ vout: 1, isToSign: false }),
          input({ vout: 2, value: 60_000, address: user }),
        ],
        [foreign(546), own(546, user), foreign(100_000)],
        answer => {
          answer.inputInfos[1].inscriptions = [art('art', 7)]
          answer.inscriptions = { art: { address: SELLER } }
          land(answer)
          const isAtUser = answer.outputInfos[1].inscriptions.length === 1
          expect(isAtUser).toBe(value === 546)
          change?.(answer)
        }
      ).receivedAssets
    expect(cardWith(SEGWIT, 546)).toEqual([])
    expect(cardWith(TAPROOT, 100_000)).toEqual([])
    expect(cardWith(TAPROOT, 546)).toEqual([ART])
    for (const value of [545, 1_200, undefined]) {
      expect(cardWith(TAPROOT, 546, answer => (answer.inputInfos[0].value = value))).toEqual([])
    }
  })

  it('are listed once each, without tokens and without a number that is missing', () => {
    const change = (answer: any) => {
      for (const info of [answer.inputInfos[0], answer.outputInfos[0]]) {
        info.inscriptions = [art('art', 7), art('art', 7), art('0123456789')]
        info.runes = [rune('100')]
      }
      answer.inscriptions['0123456789'] = { address: SELLER }
    }
    expect(arrives({ change })).toEqual([
      ART,
      { type: 'inscription', id: '0123456789', name: '#01234567' },
    ])
  })

  it('show a brc-20 transfer as a plain inscription, because it may be used up', () => {
    const change = (answer: any) =>
      (answer.inscriptions.art.brc20 = { op: 'transfer', tick: 'ordi', amt: '12.5' })
    expect(arrives({ change })).toEqual([ART])
  })

  it('are listed next to an output without an address, whatever the answer calls it', () => {
    const data = { script: '6a01', address: '', value: 0, isMine: false }
    for (const address of [undefined, '', 'OP_RETURN 01 ']) {
      const change = (answer: any) => (answer.outputInfos[1].address = address)
      expect(arrives({ outputs: [own(546), data], change })).toEqual([ART])
    }
  })

  it.each<[string, Parameters<typeof buy>[0]]>([
    ['others can add inputs', { coin: { sighashType: ALL_ANYONECANPAY } }],
    ['the other outputs can change', { coin: { sighashType: 0x03 } }],
    ['only one output is agreed to', { coin: { sighashType: SINGLE_ANYONECANPAY } }],
    ['the user signs nothing', { coin: { isToSign: false } }],
    ['they go to someone else', { outputs: [foreign(546), own(546)] }],
    [
      'the output has no address in the answer',
      { change: answer => delete answer.outputInfos[0].address },
    ],
    [
      'they are in a coin of the user that is not signed',
      { seller: { isMine: true }, owner: TAPROOT },
    ],
    ['the user is their owner', { owner: TAPROOT }],
    ['they have another owner than the coin', { owner: 'bc1q-another' }],
    ['nobody is known to own the coin', { seller: { address: '' }, owner: '' }],
    [
      'the answer gives another address for the coin',
      { change: answer => (answer.inputInfos[0].address = TAPROOT) },
    ],
    ['their owner is unknown', { change: answer => (answer.inscriptions = {}) }],
    ['the transaction makes them', { change: answer => (answer.inputInfos[0].inscriptions = []) }],
    [
      'the answer has them in two outputs',
      { change: answer => (answer.outputInfos[1].inscriptions = [art('art', 7)]) },
    ],
  ])('are not listed when %s', (_, options) => {
    expect(arrives(options)).toEqual([])
  })

  it('are not listed when a signed coin has them too', () => {
    const card = buy({ change: answer => (answer.inputInfos[1].inscriptions = [art('art', 7)]) })
    expect(card).toMatchObject({ isChecked: true, assets: [ART], receivedAssets: [] })
  })

  it('are not listed when the user signs for them in a shared escrow', () => {
    const seller = { isToSign: true, isMine: false, address: 'bc1p-escrow' }
    const card = buy({ seller, owner: 'bc1p-escrow' })
    expect(card).toMatchObject({ isChecked: true, assets: [ART], receivedAssets: [] })
  })

  it('are not listed when one of two signatures leaves the outputs open', () => {
    const coins = [undefined, SINGLE_ANYONECANPAY].map((sighashType, index) =>
      input({ vout: index + 1, sighashType })
    )
    const card = cardOf([input({ isToSign: false }), ...coins], [own(546)], answer => {
      answer.inputInfos[0].inscriptions = [art('art', 7)]
      answer.inscriptions = { art: { address: SELLER } }
      land(answer)
      expect(answer.outputInfos[0].inscriptions).toHaveLength(1)
    })
    expect(card).toMatchObject({ isChecked: true, receivedAssets: [] })
  })

  it('make the answer useless when it mixes up two outputs of the same value', () => {
    const outputs = [own(546), foreign(546)]
    const card = buy({ outputs, change: answer => answer.outputInfos.reverse() })
    expect(card).toMatchObject({ isChecked: false, receivedAssets: [], btcChange: null })
    expect(isRefusedCard(card)).toBe(false)
  })
})

describe('a transaction on two cards', () => {
  /** The user signs one coin on each card: their own, and one that looks like someone else's. */
  const cardsOf = (secondCoin: Partial<Input> = {}) => {
    const items = [0, 1].map(signed =>
      createInfo(
        [
          input({ value: BTC, isToSign: signed === 1, isMine: false, address: 'bc1p-escrow' }),
          input({ vout: 1, value: 1_000, isToSign: signed === 0, isMine: true, address: TAPROOT }),
        ].map((coin, index) => (signed === 1 && index === 0 ? { ...coin, ...secondCoin } : coin)),
        [own(BTC / 2), foreign(BTC / 2)]
      )
    )
    const answers = items.map(item => {
      const answer = createAnswer(item)
      answer.inputInfos[0].inscriptions = [art('art', 7)]
      answer.outputInfos[0].inscriptions = [art('art', 7)]
      answer.inscriptions = { art: { address: 'bc1p-escrow' } }
      return answer
    })
    return createPsbtBundleCards(items, answers)
  }

  it('shows no amount and no arrivals, because the other coin is signed on the second card', () => {
    expect(cardsOf()).toMatchObject([
      { isChecked: true, assets: [], receivedAssets: [], btcChange: null },
      { isChecked: true, assets: [{ name: '#7' }], receivedAssets: [], btcChange: null },
    ])
  })

  it.each([{ vout: 5 }, { txid: 'b'.repeat(64) }])('shows both for another coin: %o', coin => {
    expect(cardsOf(coin)[0]).toMatchObject({
      receivedAssets: [{ name: '#7' }],
      btcChange: BTC / 2 - 1_000,
    })
  })
})

describe('an output without an ordinary address', () => {
  // Pay-to-Anchor, where the server gives the script in hex in place of the address
  const anchor = { script: '51024e73', address: 'bc1pfeessrawgf', value: 330, isMine: false }
  const cardWith = (address: string) =>
    cardOf(
      [input({ isToSign: false }), input({ vout: 1, value: 60_000 })],
      [own(546), foreign(50_000), anchor],
      answer => {
        answer.inputInfos[0].inscriptions = [art('art', 7)]
        answer.outputInfos[0].inscriptions = [art('art', 7)]
        answer.outputInfos[2].address = address
        answer.inscriptions = { art: { address: SELLER } }
      }
    )

  it.each([anchor.script, anchor.address])('keeps the card when the answer says %s', address => {
    expect(cardWith(address)).toMatchObject({
      isChecked: true,
      receivedAssets: [{ name: '#7' }],
      btcChange: 546 - 60_000,
    })
  })

  it.each(['51024e74', 'bc1q-another'])('makes an answer that says %s useless', address => {
    expect(cardWith(address)).toMatchObject({ isChecked: false, receivedAssets: [] })
  })
})

describe('risks', () => {
  const inputs = [input()]
  const outputs = [own(500)]

  it('shows danger and warning without refusing', () => {
    const risks = [
      risk(RiskType.INSCRIPTION_BURNING, 'danger'),
      risk(RiskType.LOW_FEE_RATE, 'warning'),
    ]
    const card = cardOf(inputs, outputs, answer => (answer.risks = risks))
    expect(card.risks).toEqual(risks)
    expect(isRefusedCard(card)).toBe(false)
  })

  it('refuses critical risks, known scams, SIGHASH_NONE and unreadable transactions', () => {
    const info = createInfo(inputs, outputs)
    const answer = createAnswer(info)
    const critical = { ...answer, risks: [risk(RiskType.SCAMMER_ADDRESS, 'critical')] }
    const unreadable = { parseError: true } as PsbtLocalInfo
    for (const card of [
      createPsbtBundleCard(info, critical),
      createPsbtBundleCard(info, { ...answer, isScammer: true }),
      createPsbtBundleCard({ ...info, hasSighashNone: true }, answer),
      createPsbtBundleCard(unreadable, answer),
      createPsbtBundleCard(undefined, undefined),
      // Also when the rest of the answer is of no use.
      createPsbtBundleCard(info, { risks: critical.risks }),
      createPsbtBundleCard(info, { isScammer: true }),
    ]) {
      expect(isRefusedCard(card)).toBe(true)
    }
    expect(isRefusedCard(createPsbtBundleCard(info, answer))).toBe(false)
  })
})

describe('an answer that is of no use', () => {
  const info = createInfo([input()], [own(5_000)])
  const change = (update: (answer: any) => void) => {
    const answer = createAnswer(info)
    answer.inputInfos[0].inscriptions = [art('art', 7)]
    answer.risks = [risk(RiskType.INSCRIPTION_BURNING, 'danger')]
    update(answer)
    return answer
  }

  it.each<[string, unknown]>([
    ['none', undefined],
    ['text', 'error'],
    ['nothing in it', {}],
    ['no risks', change(answer => delete answer.risks)],
    ['another input', change(answer => (answer.inputInfos[0].txid = 'b'.repeat(64)))],
    ['another output number', change(answer => (answer.inputInfos[0].vout = 1))],
    ['another input value', change(answer => (answer.inputInfos[0].value = 547))],
    ['another output value', change(answer => (answer.outputInfos[0].value = 4_999))],
    ['another output address', change(answer => (answer.outputInfos[0].address = 'bc1q-another'))],
    ['a missing output', change(answer => (answer.outputInfos = []))],
    ['an empty input', change(answer => (answer.inputInfos = [null]))],
    ['no inscriptions', change(answer => (answer.inscriptions = null))],
    ['no list of assets', change(answer => delete answer.inputInfos[0].inscriptions)],
    ['a broken inscription', change(answer => (answer.inputInfos[0].inscriptions = [null]))],
    ['an unreadable amount', change(answer => (answer.inputInfos[0].runes = [rune('1.5')]))],
    ['a missing amount', change(answer => (answer.inputInfos[0].alkanes = [{}]))],
    ...[RiskType.INDEXER_API_DOWN, RiskType.RUNES_API_DOWN, RiskType.UTXO_INDEXING].map(
      (type): [string, unknown] => [
        `the service problem ${RiskType[type]}`,
        change(answer => answer.risks.push(risk(type, 'warning'))),
      ]
    ),
  ])('%s: no assets, amounts or other risks', (_, answer) => {
    expect(createPsbtBundleCard(info, answer)).toEqual({
      isReadable: true,
      isChecked: false,
      risks: [],
      assets: [],
      receivedAssets: [],
      btcChange: null,
    })
  })
})

describe('an answer with a broken field', () => {
  const info = createInfo([input()], [own(5_000)])
  /** Every kind of field that the cards read */
  const createFullAnswer = () => {
    const answer = createAnswer(info)
    answer.inputInfos[0].inscriptions = [art('coin', 7)]
    answer.inputInfos[0].runes = [rune('100')]
    answer.inputInfos[0].alkanes = [
      { alkaneid: '2:0', name: 'DIESEL', amount: '5', divisibility: 8 },
    ]
    answer.inscriptions = { coin: { brc20: { op: 'transfer', tick: 'ordi', amt: '12.5' } } }
    answer.risks = [risk(RiskType.SCAMMER_ADDRESS, 'critical')]
    return answer
  }
  const pathsOf = (value: any, path: string[] = []): string[][] =>
    value && typeof value === 'object'
      ? Object.keys(value).flatMap(key => [[...path, key], ...pathsOf(value[key], [...path, key])])
      : []
  // The last one can't be turned into text.
  const broken = [null, 5, 'text', true, {}, [], [null], [[]], { toString: 1, valueOf: 1 }]

  it('makes one card unchecked when its list of tokens is not a list', () => {
    const answer = createFullAnswer()
    answer.risks = []
    answer.inputInfos[0].runes = {}
    const cards = createPsbtBundleCards([info, info], [answer, createFullAnswer()])
    expect(cards[0]).toEqual({
      isReadable: true,
      isChecked: false,
      risks: [],
      assets: [],
      receivedAssets: [],
      btcChange: null,
    })
    expect(cards[1]).toMatchObject({ isChecked: true, assets: [{}, {}, {}] })
  })

  it.each(pathsOf(createFullAnswer()).map(path => [path.join('.'), path] as const))(
    'still gives a card that refuses, whatever %s is',
    (_, path) => {
      for (const value of broken) {
        const answer = createFullAnswer()
        const parent = path.slice(0, -1).reduce((object, key) => object[key], answer)
        parent[path.at(-1)!] = value
        // One of the two reasons to refuse is always left.
        if (path[0] === 'risks') answer.isScammer = true
        const [card] = createPsbtBundleCards([info], [answer])
        expect(isRefusedCard(card!)).toBe(true)
        if (!card!.isChecked) expect(card).toMatchObject({ assets: [], btcChange: null })
      }
    }
  )
})
