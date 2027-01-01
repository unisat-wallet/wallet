import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  isRefusedCard,
  RiskType,
  type PsbtBundleCard,
  type PsbtLocalInfo,
  type Risk,
} from '@unisat/wallet-shared'
import { readdirSync, readFileSync } from 'fs'
import { resolve } from 'path'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  // The shared extension components reach for browser APIs when they load.
  const api: any = new Proxy(() => api, { get: (_, name) => (name === 'then' ? undefined : api) })
  ;(globalThis as any).browser = api
})
vi.mock('@keystonehq/animated-qr', () => ({}))

import { SignBundle } from '../../../../apps/extension/src/ui/pages/Approval/components/SignPsbt/components/SignBundle'
import { I18nContext, type I18nContextType } from '../../src/context/I18nContext'
import {
  SignBundlePhase,
  type SignPsbtBundleLogic,
} from '../../src/ui-hooks/useSignPsbtBundleLogic'
import { createHookTestHarness } from './testHelpers'

const LOCALES = resolve(__dirname, '../../../../apps/extension/src/_locales')
const readMessages = (locale: string): Record<string, { message: string }> =>
  JSON.parse(readFileSync(resolve(LOCALES, locale, 'messages.json'), 'utf8'))
const english = readMessages('en')
const t = (key: string, values: any = {}) =>
  (english[key]?.message ?? key)
    .replace('$1', values)
    .replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match)

const createCard = (changes: Partial<PsbtBundleCard> = {}): PsbtBundleCard => ({
  isReadable: true,
  isChecked: true,
  risks: [],
  assets: [{ type: 'inscription', id: 'art', name: '#100' }],
  receivedAssets: [],
  btcChange: 50_000,
  ...changes,
})

function show(
  cards: PsbtBundleCard[],
  changes: Partial<SignPsbtBundleLogic> = {},
  psbtInfos: Partial<PsbtLocalInfo>[] = []
) {
  const bundle: SignPsbtBundleLogic = {
    phase: SignBundlePhase.REVIEW,
    progress: { done: 0, total: 0 },
    cards,
    refusedIndex: cards.findIndex(isRefusedCard),
    onViewed: vi.fn(),
    onSign: vi.fn(),
    close: vi.fn(),
    ...changes,
  }
  const items = cards.map((_, index) => ({
    buttonText: t('view'),
    buttonPreset: 'primary',
    onClick: vi.fn(),
    psbtInfo: psbtInfos[index] as PsbtLocalInfo | undefined,
  }))
  const onReject = vi.fn()
  const { wrapper, tools } = createHookTestHarness()
  render(
    React.createElement(
      I18nContext.Provider,
      { value: { t } as unknown as I18nContextType },
      React.createElement(SignBundle, { bundle, items, onReject })
    ),
    { wrapper }
  )
  return { bundle, items, onReject, tools }
}

/** The text of a card below its name and button */
const cardText = (index = 0) =>
  screen
    .getByTestId(`sign-bundle-card-${index}`)
    .textContent!.replace(`Transaction ${index + 1}View`, '')
const risk = (type: RiskType, level: Risk['level'], title = ''): Risk => ({
  type,
  level,
  title,
  desc: '',
})

afterEach(cleanup)

describe('bundle screen', () => {
  it('shows real progress and a way out while checking', () => {
    const { onReject } = show([], {
      phase: SignBundlePhase.CHECKING,
      progress: { done: 3, total: 10 },
    })
    const ring = screen.getByRole('progressbar')
    expect(ring.getAttribute('aria-valuenow')).toBe('3')
    expect(ring.getAttribute('aria-valuemax')).toBe('10')
    expect(ring.textContent).toBe('3 of 10')
    expect(screen.queryByTestId('sign-bundle-sign')).toBeNull()
    fireEvent.click(screen.getByTestId('sign-bundle-reject'))
    expect(onReject).toHaveBeenCalledTimes(1)
  })

  it('shows listings and a separate payment to the site, then signs with one click', () => {
    const payment = createCard({ assets: [], btcChange: -100_000_200 })
    const { bundle, items } = show([createCard(), createCard(), payment])
    expect(screen.getByText('Transactions: 3')).toBeTruthy()
    expect(cardText(0)).toBe('You sendInscription #100You receive0.00050000 BTC')
    expect(cardText(2)).toBe('You send1.00000200 BTC')

    fireEvent.click(screen.getAllByText('View')[1]!)
    expect(items[1]!.onClick).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('sign-bundle-sign').textContent).toBe('Sign all (3)')
    fireEvent.click(screen.getByTestId('sign-bundle-sign'))
    expect(bundle.onSign).toHaveBeenCalledTimes(1)
  })

  it('shows tokens with amount, name and ID, and that some may come back', () => {
    show([
      createCard({
        btcChange: 0,
        assets: [
          { type: 'brc20', id: 'coin', name: 'ordi', amount: '12.5' },
          { type: 'runes', id: '840000:3', name: 'RUNE', amount: '350', divisibility: 2 },
        ],
      }),
      createCard(),
    ])
    expect(cardText(0)).toBe(
      'You send12.5 ordi (brc-20)3.5 RUNE (840000:3)Some may come back. Open it to check.'
    )
    expect(cardText(1)).not.toContain('Some may come back')
  })

  it('says how many assets are not listed', () => {
    const assets = Array.from({ length: 9 }, (_, index) => ({
      type: 'inscription' as const,
      id: `art-${index}`,
      name: `#${index}`,
    }))
    show([createCard({ assets })])
    expect(cardText()).toContain('Inscription #5and 3 more assets')
  })

  it('shows what a purchase brings in, with or without a known price', () => {
    const inscriptions = Array.from({ length: 8 }, (_, index) => ({
      type: 'inscription' as const,
      id: `art-${index}`,
      name: `#${index}`,
    }))
    const purchase = { assets: [], receivedAssets: inscriptions.slice(0, 1) }
    show([
      createCard({ ...purchase, btcChange: -50_000 }),
      createCard({ ...purchase, btcChange: null }),
      createCard({
        assets: inscriptions.slice(1, 2),
        receivedAssets: inscriptions,
        btcChange: 900,
      }),
    ])
    expect(cardText(0)).toBe('You send0.00050000 BTCYou receiveInscription #0')
    expect(cardText(1)).toBe('You receiveInscription #0Amount unknown, open it to check')
    expect(cardText(2)).toMatch(
      /^You sendInscription #1You receive0.00000900 BTCInscription #0.*#5and 2 more assets$/
    )
  })

  it('says when an amount is unknown, and when nothing could be checked', () => {
    show([
      createCard({ btcChange: null }),
      createCard({ isChecked: false, assets: [], btcChange: null }),
    ])
    expect(cardText(0)).toBe('You sendInscription #100Amount unknown, open it to check')
    expect(cardText(1)).toBe("Couldn't be checked")
  })

  it('labels SIGHASH_SINGLE, also on a card that could not be checked', () => {
    const unchecked = createCard({ isChecked: false, assets: [], btcChange: null })
    show([createCard(), unchecked, createCard(), createCard()], {}, [
      { hasSighashSingle: true },
      { hasSighashSingle: true },
      { hasSighashSingle: false },
    ])
    const hasLabel = [0, 1, 2, 3].map(index => cardText(index).includes('SIGHASH_SINGLE'))
    expect(hasLabel).toEqual([true, true, false, false])
  })

  it('shows risks and still signs', () => {
    const { bundle } = show([
      createCard({
        risks: [
          risk(RiskType.INSCRIPTION_BURNING, 'danger'),
          risk(99 as RiskType, 'warning', 'A new kind of risk'),
          risk(98 as RiskType, 'warning'),
        ],
      }),
    ])
    expect(cardText()).toContain(english['inscription_burning_risk_title']!.message)
    expect(cardText()).toContain('A new kind of risk')
    expect(cardText()).toContain(english['use_at_your_own_risk']!.message)
    expect(document.body.textContent).not.toContain('unknown_risk_title')
    fireEvent.click(screen.getByTestId('sign-bundle-sign'))
    expect(bundle.onSign).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Partial<PsbtBundleCard>, string]>([
    [
      'a critical risk',
      {
        risks: [
          risk(RiskType.INSCRIPTION_BURNING, 'danger'),
          risk(RiskType.SCAMMER_ADDRESS, 'critical'),
        ],
      },
      'scammer_address_risk_title',
    ],
    ['an unreadable transaction', { isReadable: false, isChecked: false }, 'parse_error'],
  ])('names %s instead of signing', (_, changes, reason) => {
    const { bundle, tools } = show([createCard(), createCard(changes)])
    fireEvent.click(screen.getByTestId('sign-bundle-sign'))
    expect(bundle.onSign).not.toHaveBeenCalled()
    expect(tools.toastError).toHaveBeenCalledWith(`Transaction 2: ${english[reason]!.message}`)
    expect(cardText(1)).toContain(english[reason]!.message)
  })

  it('leaves only Reject when the review is out of date', () => {
    show([createCard()], { phase: SignBundlePhase.EXPIRED })
    expect(screen.getByTestId('sign-bundle-reject')).toBeTruthy()
    expect(screen.queryByTestId('sign-bundle-sign')).toBeNull()
  })
})

describe('bundle texts', () => {
  const placeholders = (message = '') => (message.match(/\{\w+\}/g) ?? []).sort()
  const keys = Object.keys(english).filter(key => key.startsWith('sign_bundle_'))

  it.each(readdirSync(LOCALES).filter(name => !name.includes('.')))(
    'are complete in %s',
    locale => {
      const messages = readMessages(locale)
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) {
        expect(messages[key]?.message, key).toBeTruthy()
        expect(placeholders(messages[key]?.message), key).toEqual(
          placeholders(english[key]!.message)
        )
      }
    }
  )
})
