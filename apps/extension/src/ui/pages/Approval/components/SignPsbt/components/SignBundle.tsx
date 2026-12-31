import { ReactNode } from 'react';

import { Button, Card, Column, Content, Footer, Icon, Layout, Row, Text } from '@/ui/components';
import { getRiskContentKey } from '@/ui/components/SignPsbtWithRisksPopover';
import { ColorTypes } from '@/ui/theme/colors';
import { fontSizes } from '@/ui/theme/font';
import { bnUtils, numUtils } from '@unisat/base-utils';
import { PsbtBundleAsset, PsbtBundleCard, PsbtLocalInfo, Risk } from '@unisat/wallet-shared';
import { SignBundlePhase, SignPsbtBundleLogic, useBTCUnit, useI18n, useTools } from '@unisat/wallet-state';

import { SignProgress } from './SignProgress';

const MAX_ASSETS_PER_CARD = 6;

interface BundleItem {
  buttonText: string;
  buttonPreset: string;
  psbtInfo?: PsbtLocalInfo;
  onClick: () => void;
}

/** Starts with what stops the signing. Only the server has names for new kinds of risks. */
function getProblems({ isReadable, isChecked, risks }: PsbtBundleCard, t: ReturnType<typeof useI18n>['t']) {
  const isCritical = (risk: Risk) => Number(risk.level === 'critical');
  const titles = [...risks]
    .sort((a, b) => isCritical(b) - isCritical(a))
    .map((risk) => {
      const { title } = getRiskContentKey(risk.type);
      return title === 'unknown_risk_title' ? String(risk.title || t('use_at_your_own_risk')) : t(title);
    });
  if (!isReadable) titles.unshift(t('parse_error'));
  if (!isChecked) titles.push(t('sign_bundle_not_checked'));
  return Array.from(new Set(titles));
}

function Lines({ label, lines, color = 'white' }: { label: string; lines: string[]; color?: ColorTypes }) {
  if (lines.length === 0) return null;
  return (
    <Row justifyBetween fullX gap="md">
      <Text text={label} size="xs" color="textDim" style={{ flexShrink: 0 }} />
      <Column gap="sm" style={{ minWidth: 0 }}>
        {lines.map((line, index) => (
          <Text key={index} text={line} size="xs" color={color} textEnd wrap />
        ))}
      </Column>
    </Row>
  );
}

function BundleCard({ index, card, item }: { index: number; card: PsbtBundleCard; item: BundleItem }) {
  const { t } = useI18n();
  const btcUnit = useBTCUnit();
  const { assets, receivedAssets, btcChange, isChecked } = card;

  const getAssetLine = ({ type, id, name, amount = '', divisibility = 0 }: PsbtBundleAsset) => {
    if (type === 'inscription') return `${t('inscription')} ${name}`;
    if (type === 'brc20') return `${amount} ${name} (${t('brc20')})`;
    return `${bnUtils.toDecimalAmount(amount, divisibility)} ${name} (${id})`;
  };
  const getLines = (satoshis: number, list: PsbtBundleAsset[]) => {
    const hiddenCount = list.length - MAX_ASSETS_PER_CARD;
    return [
      ...(satoshis > 0 ? [`${numUtils.satoshisToAmount(satoshis)} ${btcUnit}`] : []),
      ...list.slice(0, MAX_ASSETS_PER_CARD).map(getAssetLine),
      ...(hiddenCount > 0 ? [t('history_more_count', String(hiddenCount))] : [])
    ];
  };

  return (
    <Card
      style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: 12, flexShrink: 0 }}
      data-testid={`sign-bundle-card-${index}`}
    >
      <Row justifyBetween itemsCenter fullX>
        <Column gap="zero">
          <Text text={`${t('transaction')} ${index + 1}`} preset="bold" />
          {item.psbtInfo?.hasSighashSingle && <Text text="SIGHASH_SINGLE" size="xs" color="warning" />}
        </Column>
        <Button
          preset={item.buttonPreset as any}
          textStyle={{ fontSize: fontSizes.sm }}
          text={item.buttonText}
          onClick={item.onClick}
          style={{ minWidth: 80, height: 25, minHeight: 25 }}
        />
      </Row>

      <Lines label={t('sign_bundle_you_send')} lines={getLines(-(btcChange ?? 0), assets)} />
      {assets.some(({ type }) => type === 'runes' || type === 'alkanes') && (
        <Text text={t('sign_bundle_may_come_back')} size="xs" color="textDim" />
      )}
      <Lines
        label={t('sign_bundle_you_receive')}
        lines={getLines(btcChange ?? 0, receivedAssets)}
        color="green_light"
      />
      {isChecked && btcChange === null && <Text text={t('sign_bundle_amount_unknown')} size="xs" color="white" />}

      {getProblems(card, t).map((text) => (
        <Row key={text} gap="sm" fullX>
          <Icon icon="alert" color="red_light2" size={14} containerStyle={{ flexShrink: 0 }} />
          <Text text={text} size="xs" color="red_light2" style={{ minWidth: 0 }} wrap />
        </Row>
      ))}
    </Card>
  );
}

export function SignBundle({
  header,
  bundle: { phase, progress, cards, refusedIndex, onSign },
  items,
  onReject
}: {
  header?: ReactNode;
  bundle: SignPsbtBundleLogic;
  items: BundleItem[];
  onReject: () => void;
}) {
  const { t } = useI18n();
  const tools = useTools();

  const onSignAll = () => {
    if (refusedIndex === -1) return onSign();
    tools.toastError(`${t('transaction')} ${refusedIndex + 1}: ${getProblems(cards[refusedIndex], t)[0]}`);
  };

  return (
    <Layout>
      {header}
      {phase === SignBundlePhase.CHECKING && <SignProgress title={t('sign_bundle_checking')} progress={progress} />}
      {phase === SignBundlePhase.SIGNING && <SignProgress title={t('sign_bundle_signing')} progress={progress} />}
      {phase === SignBundlePhase.EXPIRED && (
        <Content preset="middle">
          <Text text={t('sign_bundle_expired')} preset="title-bold" textCenter />
          <Text text={t('sign_bundle_expired_description')} preset="sub" textCenter />
        </Content>
      )}
      {phase === SignBundlePhase.REVIEW && (
        <Content>
          <Text text={t('sign_multiple_transactions')} preset="title-bold" textCenter mt="lg" />
          <Text text={`${t('transaction_count')}: ${cards.length}`} size="xs" color="textDim" textCenter />
          {cards.map((card, index) => (
            <BundleCard key={index} index={index} card={card} item={items[index]} />
          ))}
        </Content>
      )}
      <Footer>
        <Row full>
          <Button preset="default" text={t('reject_all')} onClick={onReject} full data-testid="sign-bundle-reject" />
          {phase === SignBundlePhase.REVIEW && (
            <Button
              preset="primary"
              text={`${t('sign_all')} (${cards.length})`}
              onClick={onSignAll}
              full
              data-testid="sign-bundle-sign"
            />
          )}
        </Row>
      </Footer>
    </Layout>
  );
}
