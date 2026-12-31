import {
  createPsbtBundleCard,
  createPsbtBundleCards,
  isRefusedCard,
  LocalPsbtSummary,
  PsbtBundleCard,
  PsbtLocalInfo,
  Risk,
  SignedData,
  ToSignData,
} from '@unisat/wallet-shared'
import logger from 'loglevel'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useApproval, useI18n, useTools, useWallet } from 'src/context'

export const MAX_CONCURRENT_CHECKS = 4
/** For all the checks of a bundle together */
export const CHECK_TIMEOUT_MS = 45_000

export enum SignBundlePhase {
  /** Not a bundle with assets, or not ready to be checked yet */
  IDLE,
  CHECKING,
  REVIEW,
  SIGNING,
  /** The account, network or request changed, so this review can't be used */
  EXPIRED,
}

export interface SignBundleProgress {
  done: number
  total: number
}

/** Everything a review was made for. Any difference makes it unusable. */
interface ReviewedRequest {
  key: string
  toSignDatas: ToSignData[]
  items: PsbtLocalInfo[]
  account: LocalPsbtSummary['account']
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Stops waiting after the time limit. The work itself goes on, but is ignored. */
export const limitCheckTime = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    wait(CHECK_TIMEOUT_MS).then(() => {
      throw new Error('No answer in time')
    }),
  ])

/** The active run of a review that is over */
const CLOSED = Symbol('closed')

const getRequestKey = (origin: string | undefined, toSignDatas: ToSignData[] | undefined) =>
  JSON.stringify([origin ?? '', toSignDatas])

/**
 * Checks and signs a bundle of transactions that holds inscriptions or tokens.
 * One click signs all of them, and the site receives every signature or none.
 */
export function useSignPsbtBundleLogic({
  toSignDatas,
  origin,
  isReady,
  localPsbtSummary,
  handleConfirm,
}: {
  toSignDatas: ToSignData[]
  origin: string | undefined
  isReady: boolean
  localPsbtSummary: LocalPsbtSummary | null
  handleConfirm: ((signedDatas: SignedData[]) => void) | undefined
}) {
  const wallet = useWallet()
  const tools = useTools()
  const { t } = useI18n()
  const { getApproval, resolveApproval } = useApproval()

  const [phase, setPhase] = useState(SignBundlePhase.IDLE)
  const [progress, setProgress] = useState<SignBundleProgress>({ done: 0, total: 0 })
  const [checkedCards, setCheckedCards] = useState<PsbtBundleCard[]>([])
  const [viewedRefusals, setViewedRefusals] = useState<Record<string, Risk[]>>({})

  const reviewed = useRef<ReviewedRequest | null>(null)
  // The current round of checking or signing. Replacing it stops the round and
  // makes everything that still arrives from it irrelevant.
  const activeRun = useRef<symbol | null>(null)

  const requestKey = useMemo(() => getRequestKey(origin, toSignDatas), [origin, toSignDatas])

  /** Ends the review. Running requests finish, but their answers are ignored. */
  const close = () => {
    activeRun.current = CLOSED
  }
  const expire = () => {
    close()
    setPhase(SignBundlePhase.EXPIRED)
  }

  const runChecks = async (request: ReviewedRequest) => {
    const run = Symbol('check')
    activeRun.current = run
    const isActive = () => activeRun.current === run
    const total = request.toSignDatas.length
    const answers: unknown[] = []
    let started = 0
    let done = 0

    setPhase(SignBundlePhase.CHECKING)
    setProgress({ done, total })

    const worker = async () => {
      while (isActive() && started < total) {
        const index = started++
        const { psbtHex, toSignInputs } = request.toSignDatas[index]!
        try {
          answers[index] = await wallet.decodePsbt(psbtHex, origin || '', toSignInputs)
        } catch (e) {
          logger.error(`Failed to check PSBT ${index}:`, e)
        }
        if (isActive()) setProgress({ done: ++done, total })
      }
    }
    const workers = Array.from({ length: MAX_CONCURRENT_CHECKS }, worker)
    await limitCheckTime(Promise.all(workers)).catch(() => undefined)

    if (!isActive()) return
    activeRun.current = null
    setCheckedCards(createPsbtBundleCards(request.items, answers))
    setPhase(SignBundlePhase.REVIEW)
  }

  useEffect(() => {
    activeRun.current = null
    return close
  }, [])

  useEffect(() => {
    if (phase !== SignBundlePhase.IDLE || activeRun.current) return
    if (!isReady || !localPsbtSummary) return
    reviewed.current = {
      key: requestKey,
      toSignDatas: JSON.parse(requestKey)[1],
      items: localPsbtSummary.items,
      account: localPsbtSummary.account,
    }
    void runChecks(reviewed.current)
  }, [phase, isReady, localPsbtSummary])

  // Before anything else can happen with the new request.
  useLayoutEffect(() => {
    if (!reviewed.current || reviewed.current.key === requestKey) return
    if (activeRun.current !== CLOSED) expire()
  }, [requestKey])

  /** Compares the review with what the wallet and the approval hold right now. */
  const isReviewCurrent = async (request: ReviewedRequest) => {
    const [account, chainType, approval] = await Promise.all([
      wallet.getCurrentAccount(),
      wallet.getChainType(),
      handleConfirm ? undefined : getApproval(),
    ])
    const { account: reviewedAccount } = request
    return (
      reviewedAccount !== undefined &&
      account?.address === reviewedAccount.address &&
      account?.pubkey === reviewedAccount.pubkey &&
      chainType === reviewedAccount.chainType &&
      request.toSignDatas.every(({ toSignInputs }) =>
        toSignInputs.every(input => input.publicKey === reviewedAccount.pubkey)
      ) &&
      (handleConfirm !== undefined ||
        getRequestKey(approval?.params?.session?.origin, approval?.params?.data?.toSignDatas) ===
          request.key)
    )
  }

  const getViewKey = (index: number) => `${index}:${requestKey}`

  /**
   * The view asks the server itself, sometimes before the list exists. When that
   * answer refuses the transaction, so does the list.
   */
  const onViewed = (index: number, answer: unknown) => {
    // Without the PSBT, only the risks that refuse the transaction are left.
    const { risks } = createPsbtBundleCard(undefined, answer)
    if (risks.length > 0) setViewedRefusals(all => ({ ...all, [getViewKey(index)]: risks }))
  }

  const cards = useMemo(
    () =>
      checkedCards.map((card, index) => {
        const risks = viewedRefusals[getViewKey(index)]
        return risks ? { ...card, risks: [...risks, ...card.risks] } : card
      }),
    [checkedCards, viewedRefusals, requestKey]
  )

  /** The first transaction that can't be signed in a bundle, or -1 */
  const refusedIndex = cards.findIndex(isRefusedCard)

  const onSign = async () => {
    const request = reviewed.current
    if (phase !== SignBundlePhase.REVIEW || refusedIndex !== -1) return
    if (!request || activeRun.current) return
    const run = Symbol('sign')
    activeRun.current = run
    const isActive = () => activeRun.current === run
    const total = request.toSignDatas.length

    setPhase(SignBundlePhase.SIGNING)
    setProgress({ done: 0, total })

    const signedDatas: SignedData[] = []
    try {
      // Let React paint the progress before heavy signing work begins.
      await wait(50)
      while (isActive()) {
        const isCurrent = await isReviewCurrent(request)
        if (!isActive()) return
        if (!isCurrent) return expire()
        if (signedDatas.length === total) break

        const signedData = await wallet.signPsbtV2(request.toSignDatas[signedDatas.length]!)
        if (!signedData?.psbtHex) throw new Error('The wallet returned no signature')
        signedDatas.push(signedData)
        setProgress({ done: signedDatas.length, total })
      }
    } catch (e: any) {
      if (!isActive()) return
      logger.error(`Signing failed for PSBT ${signedDatas.length}:`, e)
      activeRun.current = null
      const title = t('sign_bundle_sign_failed', { index: signedDatas.length + 1 })
      tools.toastError(`${title}: ${e?.message ?? e}`)
      setPhase(SignBundlePhase.REVIEW)
      return
    }

    if (!isActive()) return
    close()
    if (handleConfirm) {
      handleConfirm(signedDatas)
      return
    }
    try {
      await resolveApproval(signedDatas)
    } catch (e) {
      // The answer may have arrived, so it must not be sent again.
      logger.error('Failed to return the signed bundle:', e)
      expire()
    }
  }

  return { phase, progress, cards, refusedIndex, onViewed, onSign, close }
}

export type SignPsbtBundleLogic = ReturnType<typeof useSignPsbtBundleLogic>
