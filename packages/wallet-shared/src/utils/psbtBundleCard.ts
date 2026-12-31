import {
  type DecodedPsbt,
  type DecodedPsbtInput,
  type Inscription,
  type PsbtLocalInfo,
  type PsbtSigningDetails,
  type Risk,
  RiskType,
} from '../types'
import { SIGHASH_ALL, SIGHASH_ANYONECANPAY, SIGHASH_SINGLE } from './sighash'

const MAX_NAME_LENGTH = 30

/** With one of these, the server couldn't look at everything. */
const INCOMPLETE_ANSWER_RISKS = new Set([
  RiskType.INDEXER_API_DOWN,
  RiskType.ATOMICALS_API_DOWN,
  RiskType.RUNES_API_DOWN,
  RiskType.UTXO_INDEXING,
])

export interface PsbtBundleAsset {
  type: 'inscription' | 'brc20' | 'runes' | 'alkanes'
  id: string
  name: string
  /** In the smallest units for Runes and Alkanes. Not set for inscriptions. */
  amount?: string
  divisibility?: number
}

/** What the list of a bundle says about one transaction. */
export interface PsbtBundleCard {
  /** False when the PSBT couldn't be read */
  isReadable: boolean
  /** False without a usable answer from the server. Then no asset or amount is known. */
  isChecked: boolean
  risks: Risk[]
  /** Everything in the inputs that the user signs */
  assets: PsbtBundleAsset[]
  /** Inscriptions of someone else that certainly go to the user */
  receivedAssets: PsbtBundleAsset[]
  /** Satoshis that the user gets, or pays when below zero. null when that isn't certain. */
  btcChange: number | null
}

/** Bundles with such a transaction are never signed at once. */
export const isRefusedCard = ({ isReadable, risks }: PsbtBundleCard) =>
  !isReadable || risks.some(risk => risk.level === 'critical')

const hasValidAssets = ({ inscriptions, runes, alkanes }: DecodedPsbtInput) =>
  Array.isArray(inscriptions) &&
  inscriptions.every(inscription => typeof inscription?.inscriptionId === 'string') &&
  [...(runes ?? []), ...(alkanes ?? [])].every(
    token => /^\d+$/.test(token?.amount) && Number.isInteger(token.divisibility)
  )

/** Whether the answer describes this transaction */
function matchesTransaction(answer: any, { inputs, outputs }: PsbtSigningDetails) {
  return (
    answer?.inputInfos?.length === inputs.length &&
    answer.outputInfos?.length === outputs.length &&
    Boolean(answer.inscriptions) &&
    inputs.every(({ txid, vout, value, isToSign }, index) => {
      const info = answer.inputInfos[index]
      return (
        info?.txid === txid &&
        info.vout === vout &&
        (!isToSign || (info.value === value && hasValidAssets(info)))
      )
    }) &&
    outputs.every(({ script, address, value }, index) => {
      const info = answer.outputInfos[index]
      // The server gives the script of some outputs, like Pay-to-Anchor, in place of the address.
      const isContradicted = address && info?.address && ![address, script].includes(info.address)
      return info?.value === value && !isContradicted
    })
  )
}

/** This text comes from strangers, so they can't hide, reorder or push away other text. */
function cleanText(text: unknown) {
  const characters = Array.from(String(text ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ''))
  return characters.length > MAX_NAME_LENGTH
    ? `${characters.slice(0, MAX_NAME_LENGTH).join('')}…`
    : characters.join('')
}

const createInscription = ({ inscriptionId: id, inscriptionNumber }: Inscription) => ({
  type: 'inscription' as const,
  id,
  name: `#${inscriptionNumber ?? id.slice(0, 8)}`,
})

function getAssets(answer: DecodedPsbt, { inputs }: PsbtSigningDetails): PsbtBundleAsset[] {
  const assets = new Map<string, PsbtBundleAsset>()
  const addToken = (asset: PsbtBundleAsset & { amount: string }) => {
    const key = `${asset.type}:${asset.id}`
    const amount = BigInt(assets.get(key)?.amount ?? 0) + BigInt(asset.amount)
    assets.set(key, { ...asset, name: cleanText(asset.name), amount: String(amount) })
  }
  for (const input of answer.inputInfos.filter((_, index) => inputs[index]!.isToSign)) {
    for (const inscription of input.inscriptions) {
      const id = inscription.inscriptionId
      const { brc20 } = answer.inscriptions[id] ?? {}
      assets.set(
        id,
        brc20?.op === 'transfer' && brc20.amt
          ? { type: 'brc20', id, name: cleanText(brc20.tick), amount: cleanText(brc20.amt) }
          : createInscription(inscription)
      )
    }
    for (const { runeid: id, spacedRune: name, amount, divisibility } of input.runes ?? []) {
      addToken({ type: 'runes', id, name, amount, divisibility })
    }
    for (const { alkaneid: id, name, amount, divisibility } of input.alkanes ?? []) {
      addToken({ type: 'alkanes', id, name, amount, divisibility })
    }
  }
  return Array.from(assets.values())
}

type SigningInput = PsbtSigningDetails['inputs'][number]

/** Whether a signature for this input proves its value */
const provesOwnValue = ({ address, isMine }: SigningInput) =>
  /^(bc|tb)1/.test(address) || (isMine && /^[23]/.test(address))

/** Whether the user signs exactly these inputs and outputs, and the signatures prove every value. */
function isProven({ inputs }: PsbtSigningDetails) {
  const signed = inputs.filter(({ isToSign }) => isToSign)
  return (
    signed.length > 0 &&
    signed.every(({ sighashType }) => (sighashType ?? 0) <= SIGHASH_ALL) &&
    (signed.every(({ address }) => /^(bc|tb)1p/.test(address)) ||
      (inputs.length === 1 && provesOwnValue(inputs[0]!)))
  )
}

/** Whether the answer agrees with the address of an input and of every inscription in it */
function hasKnownAddress(answer: DecodedPsbt, { inputs }: PsbtSigningDetails, index: number) {
  const { address } = inputs[index]!
  const info = answer.inputInfos[index]!
  const hasSameOwner = info.inscriptions?.every(
    ({ inscriptionId }) => answer.inscriptions[inscriptionId]?.address === address
  )
  return address !== '' && info.address === address && hasSameOwner === true
}

const findHolders = (infos: { inscriptions: Inscription[] }[], id: string) =>
  infos.flatMap(({ inscriptions }, index) =>
    inscriptions?.some(({ inscriptionId }) => inscriptionId === id) ? [index] : []
  )

function getReceivedAssets(answer: DecodedPsbt, details: PsbtSigningDetails): PsbtBundleAsset[] {
  const { inputs, outputs } = details
  // An inscription can only land where the answer says when every value before it is right.
  const hasSameValues = inputs.every(
    ({ value }, index) => answer.inputInfos[index]!.value === value
  )
  if (!isProven(details) || !hasSameValues) return []
  const received = new Map<string, PsbtBundleAsset>()
  for (const inscription of answer.outputInfos.flatMap(({ inscriptions }) => inscriptions ?? [])) {
    const id = inscription.inscriptionId
    const from = findHolders(answer.inputInfos, id)
    const to = findHolders(answer.outputInfos, id)
    const isFromOthers = from.every(
      index =>
        hasKnownAddress(answer, details, index) &&
        !inputs[index]!.isToSign &&
        !inputs[index]!.isMine
    )
    const isToUser = to.every(
      index =>
        outputs[index]!.isMine && answer.outputInfos[index]!.address === outputs[index]!.address
    )
    // Without an input that holds it, the transaction makes it, and that isn't certain.
    if (from.length > 0 && isFromOthers && isToUser) {
      received.set(id, createInscription(inscription))
    }
  }
  return Array.from(received.values())
}

/** What each of the user's signatures agrees to: giving a coin for one output or for all of them. */
const getSignatures = ({ inputs, outputs }: PsbtSigningDetails) =>
  inputs.flatMap((input, index) => {
    if (!input.isToSign) return []
    const isSingle = ((input.sighashType ?? 0) & ~SIGHASH_ANYONECANPAY) === SIGHASH_SINGLE
    return [{ input, isSingle, outputs: isSingle ? outputs.slice(index, index + 1) : outputs }]
  })
type Signature = ReturnType<typeof getSignatures>[number]

/** The user's signature when it is the only one and lets others add inputs. */
function getOffer(details: PsbtSigningDetails) {
  const [offer, ...others] = getSignatures(details)
  const types = [SIGHASH_ALL | SIGHASH_ANYONECANPAY, SIGHASH_SINGLE | SIGHASH_ANYONECANPAY]
  const isOffer = others.length === 0 && types.includes(offer?.input.sighashType ?? 0)
  return isOffer && offer?.outputs.length ? offer : null
}

const isSameCoin = (a: SigningInput, b: SigningInput) => a.txid === b.txid && a.vout === b.vout

/** Whether the same outputs satisfy both signatures, so that one payment counts for two coins. */
function canShareOutputs(a: Signature, b: Signature) {
  // Each SINGLE signature needs an output of its own.
  if (isSameCoin(a.input, b.input) || (a.isSingle && b.isSingle)) return false
  const describe = ({ outputs }: Signature) =>
    outputs.map(({ script, value }) => `${value}:${script}`)
  const [first, second] = [describe(a), describe(b)]
  if (a.isSingle) return second.includes(first[0]!)
  if (b.isSingle) return first.includes(second[0]!)
  return first.join() === second.join()
}

/** Whether every input that the user doesn't sign belongs to someone else */
const hasCertainOwners = (answer: DecodedPsbt, details: PsbtSigningDetails) =>
  details.inputs.every(
    ({ isMine, isToSign }, index) => hasKnownAddress(answer, details, index) && isMine === isToSign
  )

/**
 * The user's own outputs minus the signed inputs. It is only certain when the
 * signatures prove the inputs and the others are not the user's, or for a single offer.
 */
function getBtcChange(answer: DecodedPsbt, details: PsbtSigningDetails): number | null {
  const { inputs, outputs } = details
  const sum = (items: { value: number }[]) => items.reduce((total, { value }) => total + value, 0)
  const signed = inputs.filter(({ isToSign }) => isToSign)
  const isAlone = signed.length === inputs.length
  const getChange = (agreed: typeof outputs) => {
    // A coin from another address may go back there, in an output that doesn't count as the user's.
    const isCertain = [signed, agreed].some(items => items.every(({ isMine }) => isMine))
    return isCertain ? sum(agreed.filter(({ isMine }) => isMine)) - sum(signed) : null
  }
  if (isProven(details) && (isAlone || hasCertainOwners(answer, details))) {
    return getChange(outputs)
  }
  const offer = getOffer(details)
  return offer && provesOwnValue(offer.input) ? getChange(offer.outputs) : null
}

/** Joins what the PSBT says with the server's answer, which may be missing or broken. */
export function createPsbtBundleCard(info: PsbtLocalInfo | undefined, answer: any): PsbtBundleCard {
  const details = info?.signingDetails
  const reportedRisks: Risk[] = Array.isArray(answer?.risks) ? answer.risks.filter(Boolean) : []
  const refuse = (type: RiskType): Risk => ({ type, level: 'critical', title: '', desc: '' })
  const refusals = [
    ...(answer?.isScammer ? [refuse(RiskType.SCAMMER_ADDRESS)] : []),
    ...(info?.hasSighashNone ? [refuse(RiskType.SIGHASH_NONE)] : []),
  ]
  const unchecked: PsbtBundleCard = {
    isReadable: details !== undefined,
    isChecked: false,
    risks: [...refusals, ...reportedRisks.filter(risk => risk.level === 'critical')],
    assets: [],
    receivedAssets: [],
    btcChange: null,
  }
  try {
    const isChecked =
      details !== undefined &&
      matchesTransaction(answer, details) &&
      Array.isArray(answer.risks) &&
      !reportedRisks.some(risk => INCOMPLETE_ANSWER_RISKS.has(risk.type))
    if (!isChecked) return unchecked
    return {
      isReadable: true,
      isChecked,
      risks: [...refusals, ...reportedRisks],
      assets: getAssets(answer, details),
      receivedAssets: getReceivedAssets(answer, details),
      btcChange: getBtcChange(answer, details),
    }
  } catch {
    // A field that isn't what it should be makes the whole answer useless.
    return unchecked
  }
}

/**
 * The cards of a bundle. An offer shows no amount when another signature can use its payment. And a
 * coin that the user signs for on another card isn't someone else's, also when it is in an escrow.
 */
export function createPsbtBundleCards(items: PsbtLocalInfo[], answers: unknown[]) {
  const signatures = items.flatMap(({ signingDetails }) =>
    signingDetails ? getSignatures(signingDetails) : []
  )
  return items.map((item, index) => {
    const card = createPsbtBundleCard(item, answers[index])
    const hasInputSignedElsewhere = item.signingDetails?.inputs.some(
      coin => !coin.isToSign && signatures.some(({ input }) => isSameCoin(coin, input))
    )
    if (hasInputSignedElsewhere) return { ...card, receivedAssets: [], btcChange: null }
    const offer = item.signingDetails && getOffer(item.signingDetails)
    const isShared = offer && signatures.some(signature => canShareOutputs(offer, signature))
    return isShared ? { ...card, btcChange: null } : card
  })
}
