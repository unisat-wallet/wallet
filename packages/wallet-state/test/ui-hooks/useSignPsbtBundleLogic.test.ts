import { act, renderHook } from '@testing-library/react'
import {
  KeyringType,
  RiskType,
  type LocalPsbtSummary,
  type PsbtSigningDetails,
  type Risk,
  type SignedData,
  type ToSignData,
} from '@unisat/wallet-shared'
import logger from 'loglevel'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { accountActions } from '../../src/reducers/accounts'
import {
  CHECK_TIMEOUT_MS,
  MAX_CONCURRENT_CHECKS,
  SignBundlePhase,
} from '../../src/ui-hooks/useSignPsbtBundleLogic'
import { useSignPsbtLogic } from '../../src/ui-hooks/useSignPsbtLogic'
import { createHookTestHarness, createWalletMock, deferred } from './testHelpers'

const ORIGIN = 'https://dapp.example'
const session = { origin: ORIGIN, icon: '', name: 'Test dApp' }
const reviewedAccount = {
  address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
  pubkey: '02abc123',
  type: KeyringType.HdKeyring,
}

const danger: Risk = { type: RiskType.RUNES_BURNING, level: 'danger', title: '', desc: '' }

const createRequest = (index: number): ToSignData => ({
  psbtHex: `psbt-${index}`,
  toSignInputs: [{ index: 0, publicKey: reviewedAccount.pubkey }],
  autoFinalized: false,
})
const indexOf = (psbtHex: string) => Number(psbtHex.replace('psbt-', ''))
const signatureOf = (index: number): SignedData => ({ psbtHex: `signed-${index}` })
const signatures = (count: number) => Array.from({ length: count }, (_, i) => signatureOf(i))

const createDetails = (index: number): PsbtSigningDetails => ({
  inputs: [
    {
      txid: String(index).padStart(64, '0'),
      vout: 0,
      value: 546,
      sighashType: 0x83,
      isToSign: true,
      address: reviewedAccount.address,
      isMine: true,
    },
  ],
  outputs: [
    { script: 'own', address: reviewedAccount.address, value: 50_546 + index, isMine: true },
  ],
})

function createAnswer(index: number) {
  const { inputs, outputs } = createDetails(index)
  return {
    inputInfos: inputs.map(input => ({
      ...input,
      inscriptions: [{ inscriptionId: `art-${index}` }],
      runes: [],
      alkanes: [],
    })),
    outputInfos: outputs.map(output => ({ ...output, inscriptions: [], runes: [], alkanes: [] })),
    inscriptions: {},
    risks: [] as Risk[],
    isScammer: false,
    fee: 0,
  }
}

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

function setup({
  count = 3,
  hasAssets = true,
  hasUnknownAssets = false,
  accountType = KeyringType.HdKeyring,
  handleConfirm,
  handleCancel,
}: {
  count?: number
  hasAssets?: boolean
  hasUnknownAssets?: boolean
  accountType?: string
  handleConfirm?: (signedDatas: SignedData[]) => void
  handleCancel?: () => void
} = {}) {
  const toSignDatas = Array.from({ length: count }, (_, index) => createRequest(index))
  const summary = {
    parseErrorCount: 0,
    hasSighashNone: false,
    hasSighashSingle: false,
    hasAssets,
    hasUnknownAssets,
    items: toSignDatas.map((_, index) => ({
      parseError: false,
      signingDetails: createDetails(index),
    })),
    account: {
      address: reviewedAccount.address,
      pubkey: reviewedAccount.pubkey,
      chainType: 'BITCOIN_MAINNET',
    },
  } as unknown as LocalPsbtSummary

  const wallet = Object.assign(createWalletMock(), {
    checkWebsite: vi
      .fn()
      .mockResolvedValue({ isScammer: false, warning: '', allowQuickMultiSign: true }),
    getConnectedSites: vi.fn().mockResolvedValue([]),
    analyzeLocalPsbts: vi.fn().mockResolvedValue(summary),
    getCurrentAccount: vi.fn().mockResolvedValue(reviewedAccount),
    getChainType: vi.fn().mockResolvedValue('BITCOIN_MAINNET'),
    decodePsbt: vi.fn(async (psbtHex: string): Promise<any> => createAnswer(indexOf(psbtHex))),
    signPsbtV2: vi.fn(
      async ({ psbtHex }: ToSignData): Promise<SignedData> => signatureOf(indexOf(psbtHex))
    ),
  })
  const harness = createHookTestHarness({ wallet: wallet as any })
  harness.store.dispatch(
    accountActions.setCurrent({ ...harness.store.getState().accounts.current, type: accountType })
  )
  const { approval, tools, wrapper } = harness
  approval.getApproval.mockResolvedValue({ params: { data: { toSignDatas }, session } })

  const mount = async () => {
    const view = renderHook(
      ({ requests }) =>
        useSignPsbtLogic({
          params: { data: { toSignDatas: requests }, session },
          handleConfirm,
          handleCancel,
        }),
      { wrapper, initialProps: { requests: toSignDatas } }
    )
    await advance(0)
    return view
  }
  return { wallet, approval, tools, summary, toSignDatas, mount }
}

type View = Awaited<ReturnType<ReturnType<typeof setup>['mount']>>
const bundleOf = (view: View) => view.result.current.bundle
const uncheckedOf = (view: View) =>
  bundleOf(view).cards.flatMap((card, index) => (card.isChecked ? [] : [index]))

/** Presses Sign all and lets the 50 ms pause for painting pass. */
async function sign(view: View) {
  await act(async () => void bundleOf(view).onSign())
  await advance(50)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(logger, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('checking a bundle', () => {
  it('checks every transaction with the same request as the transaction view', async () => {
    const { wallet, toSignDatas, mount } = setup({ count: 3 })
    const view = await mount()

    expect(wallet.decodePsbt.mock.calls).toEqual(
      toSignDatas.map(v => [v.psbtHex, ORIGIN, v.toSignInputs])
    )
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })

  it('never has more than four requests open and shows only finished ones', async () => {
    const { wallet, mount } = setup({ count: 10 })
    const answers = Array.from({ length: 10 }, () => deferred<any>())
    let open = 0
    let mostOpen = 0
    wallet.decodePsbt.mockImplementation(async psbtHex => {
      mostOpen = Math.max(mostOpen, ++open)
      try {
        return await answers[indexOf(psbtHex)]!.promise
      } finally {
        open--
      }
    })
    const view = await mount()
    expect(open).toBe(MAX_CONCURRENT_CHECKS)
    expect(bundleOf(view)).toMatchObject({
      phase: SignBundlePhase.CHECKING,
      progress: { done: 0, total: 10 },
    })

    // Answers arrive out of order.
    const order = [3, 0, 4, 2, 1, 6, 5, 9, 8, 7]
    for (const [position, index] of order.entries()) {
      expect(bundleOf(view).progress.done).toBe(position)
      answers[index]!.resolve(createAnswer(index))
      await advance(0)
    }

    expect(mostOpen).toBe(4)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
    expect(bundleOf(view).cards).toMatchObject(
      Array.from({ length: 10 }, (_, index) => ({
        assets: [{ id: `art-${index}` }],
        btcChange: 50_000 + index,
      }))
    )
  })

  it('reports a failed request as not checked', async () => {
    const { wallet, mount } = setup()
    wallet.decodePsbt.mockImplementation(async psbtHex => {
      if (indexOf(psbtHex) === 1) throw new Error('offline')
      return createAnswer(indexOf(psbtHex))
    })
    const view = await mount()
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
    expect(uncheckedOf(view)).toEqual([1])
  })

  it.each([
    ['from the start', 0],
    ['halfway', 6],
  ])(
    'has one time limit for a server that is silent %s, and ignores late answers',
    async (_, answered) => {
      const { wallet, approval, mount } = setup({ count: 12 })
      const late = deferred<any>()
      wallet.decodePsbt.mockImplementation(async psbtHex => {
        const index = indexOf(psbtHex)
        if (index >= answered) return late.promise
        await new Promise(resolve => setTimeout(resolve, 5_000))
        return createAnswer(index)
      })
      const view = await mount()
      await advance(CHECK_TIMEOUT_MS - 1)
      expect(bundleOf(view)).toMatchObject({
        phase: SignBundlePhase.CHECKING,
        progress: { done: answered, total: 12 },
      })
      await advance(1)
      expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
      const { cards } = bundleOf(view)
      expect(cards.map(card => card.isChecked)).toEqual(cards.map((_, index) => index < answered))

      await act(async () => late.resolve({ ...createAnswer(11), isScammer: true }))
      await advance(CHECK_TIMEOUT_MS)
      expect(wallet.decodePsbt).toHaveBeenCalledTimes(answered + MAX_CONCURRENT_CHECKS)
      expect(bundleOf(view).cards).toBe(cards)
      await sign(view)
      expect(approval.resolveApproval).toHaveBeenCalledWith(signatures(12))
    }
  )

  it.each([
    ['signs in spite of a danger', 'danger', 1],
    ['signs nothing with a critical risk', 'critical', 0],
  ] as const)('%s', async (_, level, answers) => {
    const { wallet, approval, mount } = setup()
    wallet.decodePsbt.mockImplementation(async psbtHex => ({
      ...createAnswer(indexOf(psbtHex)),
      risks: indexOf(psbtHex) === 1 ? [{ ...danger, level }] : [],
    }))
    const view = await mount()
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledTimes(answers)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(3 * answers)
  })

  it('shows the list although one answer is broken, and still refuses its scam', async () => {
    const { wallet, approval, mount } = setup()
    const brokenAnswer = (changes: object) =>
      wallet.decodePsbt.mockImplementation(async psbtHex => {
        const answer: any = createAnswer(indexOf(psbtHex))
        if (indexOf(psbtHex) !== 1) return answer
        answer.inputInfos[0].runes = {}
        return { ...answer, ...changes }
      })
    brokenAnswer({ isScammer: true })
    const refused = await mount()
    expect(bundleOf(refused)).toMatchObject({ phase: SignBundlePhase.REVIEW, refusedIndex: 1 })
    refused.unmount()

    brokenAnswer({})
    const view = await mount()
    expect(bundleOf(view)).toMatchObject({ phase: SignBundlePhase.REVIEW, refusedIndex: -1 })
    expect(uncheckedOf(view)).toEqual([1])
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledWith(signatures(3))
  })

  it('stops and starts nothing new when rejected while checking', async () => {
    const { wallet, approval, mount } = setup({ count: 10 })
    const answer = deferred<any>()
    wallet.decodePsbt.mockImplementation(() => answer.promise)
    const view = await mount()

    act(() => view.result.current.onClickBack())
    expect(approval.rejectApproval).toHaveBeenCalledTimes(1)

    await act(async () => answer.resolve(createAnswer(0)))
    await advance(60_000)
    expect(wallet.decodePsbt).toHaveBeenCalledTimes(4)
    await sign(view)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })

  it('starts no check after a rejection', async () => {
    const { wallet, summary, mount } = setup()
    const analysis = deferred<LocalPsbtSummary>()
    wallet.analyzeLocalPsbts.mockImplementation(() => analysis.promise)
    const view = await mount()
    act(() => view.result.current.onClickBack())
    await act(async () => analysis.resolve(summary))
    await advance(0)
    expect(wallet.decodePsbt).not.toHaveBeenCalled()
  })

  it('starts nothing new when the window closes while checking', async () => {
    const { wallet, mount } = setup({ count: 10 })
    const answer = deferred<any>()
    wallet.decodePsbt.mockImplementation(() => answer.promise)
    const view = await mount()
    view.unmount()
    answer.resolve(createAnswer(0))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wallet.decodePsbt).toHaveBeenCalledTimes(4)
  })
})

describe('signing a bundle', () => {
  it('returns every signature in order, once', async () => {
    const { wallet, approval, toSignDatas, mount } = setup({ count: 3 })
    const view = await mount()
    await sign(view)

    expect(wallet.signPsbtV2.mock.calls.map(([v]) => v)).toEqual(toSignDatas)
    expect(approval.resolveApproval.mock.calls).toEqual([[signatures(3)]])
    await sign(view)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(3)
    expect(approval.resolveApproval).toHaveBeenCalledTimes(1)
  })

  it('returns the signatures to a screen inside the wallet', async () => {
    const handleConfirm = vi.fn()
    const { approval, mount } = setup({ handleConfirm })
    const view = await mount()
    await sign(view)
    expect(handleConfirm.mock.calls).toEqual([[signatures(3)]])
    expect(approval.getApproval).not.toHaveBeenCalled()
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('signs a bundle with unchecked transactions when the user chooses to', async () => {
    const { wallet, approval, mount } = setup()
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    expect(uncheckedOf(view)).toEqual([0, 1, 2])
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledWith(signatures(3))
  })

  it('counts signatures that are done, and starts only once', async () => {
    const { wallet, approval, mount } = setup()
    const results = [0, 1, 2].map(() => deferred<SignedData>())
    wallet.signPsbtV2.mockImplementation(({ psbtHex }) => results[indexOf(psbtHex)]!.promise)
    const view = await mount()
    // An older render's handler still believes that signing hasn't started.
    const { onSign } = bundleOf(view)
    act(() => {
      void onSign()
      void onSign()
    })
    await advance(50)

    for (let index = 0; index < 3; index++) {
      expect(bundleOf(view)).toMatchObject({
        phase: SignBundlePhase.SIGNING,
        progress: { done: index, total: 3 },
      })
      expect(wallet.signPsbtV2).toHaveBeenCalledTimes(index + 1)
      await sign(view)
      await act(async () => results[index]!.resolve(signatureOf(index)))
    }
    expect(approval.resolveApproval.mock.calls).toEqual([[signatures(3)]])
    act(() => void onSign())
    await advance(50)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(3)
  })

  it.each([0, 1, 2])(
    'returns nothing when transaction %s fails, and signs all of them again',
    async failing => {
      const { wallet, approval, tools, mount } = setup()
      let attempt = 1
      wallet.signPsbtV2.mockImplementation(async ({ psbtHex }) => {
        const index = indexOf(psbtHex)
        if (attempt === 1 && index === failing) throw new Error('locked')
        return { psbtHex: `attempt-${attempt}-${index}` }
      })
      const view = await mount()
      await sign(view)

      expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
      expect(tools.toastError.mock.calls).toEqual([['sign_bundle_sign_failed: locked']])
      expect(wallet.signPsbtV2).toHaveBeenCalledTimes(failing + 1)
      expect(approval.resolveApproval).not.toHaveBeenCalled()

      attempt = 2
      await sign(view)
      expect(approval.resolveApproval.mock.calls).toEqual([
        [[0, 1, 2].map(index => ({ psbtHex: `attempt-2-${index}` }))],
      ])
    }
  )

  it('treats an empty signature as a failure', async () => {
    const { wallet, approval, tools, mount } = setup()
    wallet.signPsbtV2.mockResolvedValueOnce(undefined as any)
    const view = await mount()
    await sign(view)
    expect(tools.toastError).toHaveBeenCalledTimes(1)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it.each([
    ['is rejected', (view: View) => act(() => view.result.current.onClickBack())],
    ['is closed', (view: View) => view.unmount()],
  ])('stops signing and returns nothing when the window %s', async (_, stop) => {
    const { wallet, approval, mount } = setup()
    const second = deferred<SignedData>()
    wallet.signPsbtV2.mockImplementation(async ({ psbtHex }) =>
      indexOf(psbtHex) === 1 ? second.promise : signatureOf(indexOf(psbtHex))
    )
    const view = await mount()
    await sign(view)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(2)

    stop(view)
    second.resolve(signatureOf(1))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(2)
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('signs nothing when it was rejected just before', async () => {
    const { wallet, approval, mount } = setup()
    const view = await mount()
    const { onSign } = bundleOf(view)
    act(() => {
      view.result.current.onClickBack()
      void onSign()
    })
    await advance(50)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it.each([0, 1, 3])(
    'signs nothing more when it is rejected while the account is compared after %s signatures',
    async signed => {
      const { wallet, approval, mount } = setup()
      const view = await mount()
      const account = deferred<typeof reviewedAccount>()
      wallet.getCurrentAccount.mockImplementation(async () =>
        wallet.signPsbtV2.mock.calls.length === signed ? account.promise : reviewedAccount
      )
      await sign(view)
      expect(wallet.signPsbtV2).toHaveBeenCalledTimes(signed)
      act(() => view.result.current.onClickBack())
      await act(async () => account.resolve(reviewedAccount))
      await advance(60_000)
      expect(wallet.signPsbtV2).toHaveBeenCalledTimes(signed)
      expect(approval.resolveApproval).not.toHaveBeenCalled()
      expect(approval.rejectApproval).toHaveBeenCalledTimes(1)
    }
  )

  it('stays closed when a signing error arrives after a rejection', async () => {
    const { wallet, approval, tools, mount } = setup()
    const first = deferred<SignedData>()
    wallet.signPsbtV2.mockImplementation(() => first.promise)
    const view = await mount()
    await sign(view)
    act(() => view.result.current.onClickBack())
    await act(async () => first.reject(new Error('locked')))
    await advance(60_000)
    expect(tools.toastError).not.toHaveBeenCalled()
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(1)
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('does not answer again when returning the signatures fails', async () => {
    const { approval, mount } = setup()
    approval.resolveApproval.mockRejectedValue(new Error('port closed'))
    const view = await mount()
    await sign(view)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledTimes(1)
  })
})

describe('a review belongs to one request, account and network', () => {
  type Setup = ReturnType<typeof setup>
  it.each<[string, (context: Setup) => void]>([
    [
      'account',
      ({ wallet }) =>
        wallet.getCurrentAccount.mockResolvedValue({ ...reviewedAccount, pubkey: '03' }),
    ],
    [
      'address type',
      ({ wallet }) =>
        wallet.getCurrentAccount.mockResolvedValue({ ...reviewedAccount, address: 'bc1p' }),
    ],
    ['network', ({ wallet }) => wallet.getChainType.mockResolvedValue('BITCOIN_TESTNET4')],
    [
      'site',
      ({ approval, toSignDatas }) =>
        approval.getApproval.mockResolvedValue({
          params: { data: { toSignDatas }, session: { origin: 'https://other.example' } },
        }),
    ],
    [
      'request',
      ({ approval, toSignDatas }) =>
        approval.getApproval.mockResolvedValue({
          params: { data: { toSignDatas: [...toSignDatas].reverse() }, session },
        }),
    ],
    ['approval', ({ approval }) => approval.getApproval.mockResolvedValue(undefined)],
  ])('signs nothing after the %s changed', async (_, change) => {
    const context = setup()
    const view = await context.mount()
    change(context)
    await sign(view)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
    expect(context.wallet.signPsbtV2).not.toHaveBeenCalled()
    expect(context.approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('returns nothing when the account changes before the last answer', async () => {
    const { wallet, approval, mount } = setup({ count: 2 })
    wallet.signPsbtV2.mockImplementation(async ({ psbtHex }) => {
      if (indexOf(psbtHex) === 1) {
        wallet.getCurrentAccount.mockResolvedValue({ ...reviewedAccount, pubkey: '03' })
      }
      return signatureOf(indexOf(psbtHex))
    })
    const view = await mount()
    await sign(view)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(2)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('signs nothing for a key that is not the reviewed account', async () => {
    const { wallet, toSignDatas, mount } = setup()
    toSignDatas[2]!.toSignInputs[0]!.publicKey = '03'
    const view = await mount()
    await sign(view)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })

  it('signs nothing when the reviewed account is unknown', async () => {
    const { wallet, summary, mount } = setup()
    delete summary.account
    const view = await mount()
    await sign(view)
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })

  it('expires when the screen gets another request, and ignores old answers', async () => {
    const { wallet, toSignDatas, mount } = setup()
    const answer = deferred<any>()
    wallet.decodePsbt.mockImplementation(() => answer.promise)
    const view = await mount()
    view.rerender({ requests: [...toSignDatas].reverse() })
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
    await act(async () => answer.resolve(createAnswer(0)))
    expect(bundleOf(view).phase).toBe(SignBundlePhase.EXPIRED)
  })

  it('signs what was reviewed although the request object changes later', async () => {
    const { wallet, toSignDatas, mount } = setup({ handleConfirm: vi.fn() })
    const view = await mount()
    toSignDatas[0]!.psbtHex = 'psbt-9'
    await sign(view)
    expect(wallet.signPsbtV2.mock.calls[0]![0].psbtHex).toBe('psbt-0')
  })
})

describe('viewing one transaction of a bundle', () => {
  it('asks for its own answer, and signs the whole bundle afterwards', async () => {
    const { wallet, approval, mount } = setup()
    const view = await mount()
    await act(async () => view.result.current.multiSignList[1]!.onClick())
    expect(view.result.current).toMatchObject({ showMultiSignView: false, showLoading: false })
    expect(wallet.decodePsbt).toHaveBeenCalledTimes(4)

    act(() => view.result.current.onClickSign())
    await advance(50)
    expect(view.result.current.showMultiSignView).toBe(true)
    expect(wallet.signPsbtV2).toHaveBeenCalledTimes(1)

    wallet.signPsbtV2.mockImplementation(async ({ psbtHex }) => ({ psbtHex: `all-${psbtHex}` }))
    await sign(view)
    expect(approval.resolveApproval.mock.calls).toEqual([
      [[0, 1, 2].map(index => ({ psbtHex: `all-psbt-${index}` }))],
    ])
  })

  it('still answers once when every transaction is signed on its own', async () => {
    const { approval, mount } = setup({ count: 2 })
    const view = await mount()
    for (const index of [0, 1]) {
      await act(async () => view.result.current.multiSignList[index]!.onClick())
      act(() => view.result.current.onClickSign())
      await advance(50)
    }
    expect(approval.resolveApproval.mock.calls).toEqual([[signatures(2)]])
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledTimes(1)
  })

  it('returns to the review when an unchecked transaction cannot be shown', async () => {
    const { wallet, tools, approval, mount } = setup()
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    await act(async () => view.result.current.multiSignList[1]!.onClick())
    expect(view.result.current).toMatchObject({ showMultiSignView: true, showLoading: false })
    expect(tools.toastError).toHaveBeenCalledTimes(1)
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledWith(signatures(3))
  })

  it.each([
    ['a known scam', { isScammer: true }],
    ['a critical risk', { risks: [{ ...danger, level: 'critical' }] }],
  ])('refuses the bundle when only the view learns about %s', async (_, answer) => {
    const { wallet, mount } = setup()
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    expect(bundleOf(view).refusedIndex).toBe(-1)
    wallet.decodePsbt.mockResolvedValue({ ...createAnswer(1), ...answer })
    await act(async () => view.result.current.multiSignList[1]!.onClick())
    act(() => view.result.current.onClickBack())
    expect(view.result.current.showMultiSignView).toBe(true)
    expect(bundleOf(view).refusedIndex).toBe(1)
    await sign(view)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })

  describe('before the list exists', () => {
    /** Opens the view of transaction 1 while the wallet still looks for assets. */
    const openEarly = async () => {
      const context = setup()
      const analysis = deferred<LocalPsbtSummary>()
      context.wallet.analyzeLocalPsbts.mockImplementation(() => analysis.promise)
      const answer = deferred<any>()
      context.wallet.decodePsbt.mockImplementationOnce(() => answer.promise)
      context.wallet.decodePsbt.mockRejectedValue(new Error('offline'))
      const view = await context.mount()
      await act(async () => view.result.current.multiSignList[1]!.onClick())
      const showList = async () => {
        await act(async () => analysis.resolve(context.summary))
        await advance(0)
      }
      return { ...context, view, answer, showList }
    }
    const scam = { ...createAnswer(1), isScammer: true }

    it.each([
      ['a known scam', scam],
      ['a critical risk', { ...createAnswer(1), risks: [{ ...danger, level: 'critical' }] }],
    ])('remembers %s that only the view found', async (_, found) => {
      const { wallet, view, answer, showList } = await openEarly()
      await act(async () => answer.resolve(found))
      act(() => view.result.current.onClickBack())
      await showList()
      expect(bundleOf(view)).toMatchObject({ phase: SignBundlePhase.REVIEW, refusedIndex: 1 })
      expect(uncheckedOf(view)).toEqual([0, 1, 2])
      await sign(view)
      expect(wallet.signPsbtV2).not.toHaveBeenCalled()
    })

    it('remembers a refusal that arrives after the list was made', async () => {
      const { wallet, view, answer, showList } = await openEarly()
      await showList()
      expect(bundleOf(view)).toMatchObject({ phase: SignBundlePhase.REVIEW, refusedIndex: -1 })
      await act(async () => answer.resolve(scam))
      act(() => view.result.current.onClickBack())
      expect(bundleOf(view).refusedIndex).toBe(1)
      await sign(view)
      expect(wallet.signPsbtV2).not.toHaveBeenCalled()
    })

    it.each([
      ['is replaced first', true],
      ['is replaced while the view waits for its answer', false],
    ])('forgets the refusal when the request %s', async (_, isAnsweredFirst) => {
      const { approval, summary, toSignDatas, view, answer, showList } = await openEarly()
      if (isAnsweredFirst) await act(async () => answer.resolve(scam))
      act(() => view.result.current.onClickBack())
      // The new request has another transaction in the same place.
      const requests = [...toSignDatas].reverse().map((v, i) => (i === 1 ? createRequest(7) : v))
      summary.items = [2, 7, 0].map(
        index => ({ parseError: false, signingDetails: createDetails(index) }) as any
      )
      view.rerender({ requests })
      approval.getApproval.mockResolvedValue({
        params: { data: { toSignDatas: requests }, session },
      })
      if (!isAnsweredFirst) await act(async () => answer.resolve(scam))
      await showList()
      expect(bundleOf(view)).toMatchObject({ phase: SignBundlePhase.REVIEW, refusedIndex: -1 })
      await sign(view)
      expect(approval.resolveApproval).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['before the list is made', false],
      ['after the list was made', true],
    ])('returns to the list when the request fails %s', async (_, isListFirst) => {
      const { tools, approval, view, answer, showList } = await openEarly()
      if (isListFirst) await showList()
      expect(view.result.current).toMatchObject({ showMultiSignView: false, showLoading: true })
      await act(async () => answer.reject(new Error('offline')))
      expect(view.result.current).toMatchObject({ showMultiSignView: true, showLoading: false })
      expect(tools.toastError.mock.calls).toEqual([['sign_bundle_not_checked']])
      if (!isListFirst) await showList()
      expect(bundleOf(view)).toMatchObject({ phase: SignBundlePhase.REVIEW, refusedIndex: -1 })
      await sign(view)
      expect(approval.resolveApproval).toHaveBeenCalledWith(signatures(3))
    })

    it('keeps the assets that the list found itself', async () => {
      const { wallet, view, answer, showList } = await openEarly()
      await act(async () => answer.resolve(scam))
      act(() => view.result.current.onClickBack())
      wallet.decodePsbt.mockImplementation(async psbtHex => ({
        ...createAnswer(indexOf(psbtHex)),
        risks: [danger],
      }))
      await showList()
      expect(bundleOf(view).cards[1]).toMatchObject({
        isChecked: true,
        assets: [{ id: 'art-1' }],
        risks: [{ level: 'critical' }, danger],
      })
    })
  })

  it('keeps the card when the view finds nothing that refuses it', async () => {
    const { wallet, approval, mount } = setup()
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    const { cards } = bundleOf(view)
    wallet.decodePsbt.mockResolvedValue({ ...createAnswer(1), risks: [danger] })
    await act(async () => view.result.current.multiSignList[1]!.onClick())
    act(() => view.result.current.onClickBack())
    expect(bundleOf(view).cards).toEqual(cards)
    await sign(view)
    expect(approval.resolveApproval).toHaveBeenCalledWith(signatures(3))
  })

  it.each<[string, Parameters<typeof setup>[0]]>([
    ['a plain BTC bundle', { hasAssets: false }],
    ['a hardware wallet', { accountType: KeyringType.KeystoneKeyring }],
    ['a single transaction', { count: 1 }],
  ])('still takes an answer after the time limit for %s', async (_, options) => {
    const { wallet, tools, approval, mount } = setup(options)
    const answer = deferred<any>()
    wallet.decodePsbt.mockImplementation(() => answer.promise)
    const view = await mount()
    if (options?.count !== 1) act(() => view.result.current.multiSignList[0]!.onClick())
    await advance(CHECK_TIMEOUT_MS + 6_000)
    expect(view.result.current).toMatchObject({ showMultiSignView: false, showLoading: true })
    await act(async () => answer.resolve(createAnswer(0)))
    expect(view.result.current).toMatchObject({ showMultiSignView: false, showLoading: false })
    expect(view.result.current.currentDecodedPsbt).toEqual(createAnswer(0))
    expect(tools.toastError).not.toHaveBeenCalled()
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('returns to a plain BTC bundle when the request fails', async () => {
    const { wallet, tools, mount } = setup({ hasAssets: false })
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    await act(async () => view.result.current.multiSignList[1]!.onClick())
    expect(view.result.current).toMatchObject({ showMultiSignView: true, showLoading: false })
    expect(tools.toastError.mock.calls).toEqual([['sign_bundle_not_checked']])
  })

  it.each<[string, Parameters<typeof setup>[0]]>([
    ['a single transaction', { count: 1 }],
    ['a hardware wallet', { accountType: KeyringType.KeystoneKeyring }],
    ['a cold wallet', { accountType: KeyringType.ColdWalletKeyring }],
    ['a read-only wallet', { accountType: KeyringType.ReadonlyKeyring }],
  ])('changes nothing when the request fails for %s', async (_, options) => {
    const { wallet, tools, mount } = setup(options)
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    if (options?.count !== 1) {
      await act(async () => view.result.current.multiSignList[1]!.onClick())
    }
    expect(view.result.current).toMatchObject({ showMultiSignView: false, showLoading: true })
    expect(tools.toastError).not.toHaveBeenCalled()
  })

  it('comes back after the time limit although the background never answers', async () => {
    const { wallet, tools, mount } = setup()
    wallet.decodePsbt.mockRejectedValue(new Error('offline'))
    const view = await mount()
    wallet.decodePsbt.mockImplementation(() => new Promise(() => {}))
    act(() => view.result.current.multiSignList[1]!.onClick())
    await advance(CHECK_TIMEOUT_MS - 1)
    expect(view.result.current.showLoading).toBe(true)
    await advance(1)
    expect(view.result.current).toMatchObject({ showMultiSignView: true, showLoading: false })
    expect(tools.toastError).toHaveBeenCalledWith('sign_bundle_not_checked')
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
  })
})

describe('requests that keep the existing rules', () => {
  const quickSign = async (view: View) => {
    await act(async () => void view.result.current.onQuickMultiSign())
    await advance(50)
  }

  it('does not review a plain BTC bundle and signs it as before', async () => {
    const { wallet, approval, mount } = setup({ hasAssets: false })
    const view = await mount()
    expect(view.result.current).toMatchObject({ isBundleReview: false, allowQuickMultiSign: true })
    expect(wallet.decodePsbt).not.toHaveBeenCalled()

    const last = deferred<SignedData>()
    wallet.signPsbtV2.mockImplementation(async ({ psbtHex }) =>
      indexOf(psbtHex) === 2 ? last.promise : signatureOf(indexOf(psbtHex))
    )
    await quickSign(view)
    expect(view.result.current.quickSignProgress).toEqual({ done: 2, total: 3 })
    await act(async () => last.resolve(signatureOf(2)))
    expect(view.result.current.quickSignProgress).toBeNull()
    expect(approval.resolveApproval.mock.calls).toEqual([[signatures(3)]])
  })

  it('does not count a failed signature of a plain BTC bundle as done', async () => {
    const { wallet, tools, approval, mount } = setup({ hasAssets: false })
    const last = deferred<SignedData>()
    wallet.signPsbtV2.mockImplementation(async ({ psbtHex }) => {
      if (indexOf(psbtHex) === 0) throw new Error('locked')
      return indexOf(psbtHex) === 2 ? last.promise : signatureOf(1)
    })
    const view = await mount()
    await quickSign(view)
    expect(view.result.current.quickSignProgress).toEqual({ done: 1, total: 3 })
    await act(async () => last.resolve(signatureOf(2)))
    expect(tools.toastError).toHaveBeenCalledWith('Signing failed for PSBT 0: locked')
    expect(approval.resolveApproval).not.toHaveBeenCalled()
  })

  it('starts the ring only after the asset lookup', async () => {
    const { wallet, summary, mount } = setup({ hasAssets: false })
    const analysis = deferred<LocalPsbtSummary>()
    wallet.analyzeLocalPsbts.mockImplementation(() => analysis.promise)
    const signature = deferred<SignedData>()
    wallet.signPsbtV2.mockImplementation(() => signature.promise)
    const view = await mount()
    await quickSign(view)
    expect(view.result.current.quickSignProgress).toBeNull()
    await act(async () => analysis.resolve(summary))
    expect(view.result.current.quickSignProgress).toEqual({ done: 0, total: 3 })
  })

  it('does not review a bundle when its analysis fails', async () => {
    const { wallet, mount } = setup()
    wallet.analyzeLocalPsbts.mockRejectedValue(new Error('offline'))
    const view = await mount()
    expect(view.result.current).toMatchObject({ isBundleReview: false, showMultiSignView: true })
  })

  it('does not review a single transaction', async () => {
    const { wallet, approval, mount } = setup({ count: 1 })
    const view = await mount()
    expect(view.result.current.isBundleReview).toBe(false)
    expect(wallet.analyzeLocalPsbts).not.toHaveBeenCalled()
    expect(wallet.decodePsbt.mock.calls[0]).toHaveLength(3)
    act(() => view.result.current.onClickSign())
    await advance(50)
    expect(approval.resolveApproval.mock.calls).toEqual([[signatures(1)]])
  })

  const OTHER_ACCOUNTS = [
    KeyringType.KeystoneKeyring,
    KeyringType.ColdWalletKeyring,
    KeyringType.ReadonlyKeyring,
    KeyringType.WatchAddressKeyring,
  ]
  it.each(OTHER_ACCOUNTS)(
    'changes nothing for %s when the asset lookup fails',
    async accountType => {
      const states = []
      for (const hasUnknownAssets of [false, true]) {
        const { wallet, tools, approval, mount } = setup({
          accountType,
          hasAssets: false,
          hasUnknownAssets,
        })
        const view = await mount()
        await quickSign(view)
        const { isBundleReview, showMultiSignView } = view.result.current
        expect(isBundleReview).toBe(false)
        states.push([
          showMultiSignView,
          ...[tools.toastError, wallet.decodePsbt, wallet.signPsbtV2, approval.resolveApproval].map(
            call => call.mock.calls
          ),
        ])
      }
      expect(states[1]).toEqual(states[0])
    }
  )

  it.each(OTHER_ACCOUNTS)('does not review or sign a bundle for %s', async accountType => {
    const { wallet, tools, mount } = setup({ accountType })
    const view = await mount()
    expect(view.result.current).toMatchObject({ isBundleReview: false, showMultiSignView: true })
    await quickSign(view)
    expect(tools.toastError).toHaveBeenCalledTimes(1)
    expect(wallet.decodePsbt).not.toHaveBeenCalled()
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })

  it.each([
    ['is a known scam', { isScammer: true, warning: '', allowQuickMultiSign: true }],
    ['could not be checked', new Error('offline')],
  ])('does not review a bundle when the site %s', async (_, result) => {
    const { wallet, mount } = setup()
    if (result instanceof Error) wallet.checkWebsite.mockRejectedValue(result)
    else wallet.checkWebsite.mockResolvedValue(result)
    const view = await mount()
    expect(view.result.current).toMatchObject({ isBundleReview: false, canSign: false })
    expect(wallet.decodePsbt).not.toHaveBeenCalled()
  })

  it('reviews and signs a bundle whose assets are unknown', async () => {
    const { approval, mount } = setup({ hasAssets: false, hasUnknownAssets: true })
    const view = await mount()
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
    await sign(view)
    expect(approval.resolveApproval.mock.calls).toEqual([[signatures(3)]])
  })

  it.each([
    ['are known', {}],
    ['stay unknown', { hasAssets: false, hasUnknownAssets: true }],
  ])('takes over when Sign all is pressed before the assets %s', async (_, assets) => {
    const { wallet, tools, summary, mount } = setup(assets)
    const analysis = deferred<LocalPsbtSummary>()
    wallet.analyzeLocalPsbts.mockImplementation(() => analysis.promise)
    const view = await mount()
    await quickSign(view)
    await act(async () => analysis.resolve(summary))
    await advance(0)
    expect(tools.toastError).not.toHaveBeenCalled()
    expect(bundleOf(view).phase).toBe(SignBundlePhase.REVIEW)
    expect(wallet.decodePsbt).toHaveBeenCalledTimes(3)
    expect(wallet.signPsbtV2).not.toHaveBeenCalled()
  })
})
