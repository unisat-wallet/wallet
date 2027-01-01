import VirtualList, { ListRef } from 'rc-virtual-list';
import { forwardRef, useEffect, useRef } from 'react';

import { Button, Card, Column, Content, Footer, Header, Input, Layout, Row, Text } from '@/ui/components';
import { BtcUsd } from '@/ui/components/BtcUsd';
import ColdWalletSignPsbt from '@/ui/components/ColdWallet/ColdWalletSignPsbt';
import { ContractPopover } from '@/ui/components/ContractPopover';
import LoadingPage from '@/ui/components/LoadingPage';
import { PhishingDetection } from '@/ui/components/PhishingDetection';
import { SignPsbtWithRisksPopover } from '@/ui/components/SignPsbtWithRisksPopover';
import WebsiteBar from '@/ui/components/WebsiteBar';
import KeystoneSignScreen from '@/ui/pages/Wallet/KeystoneSignScreen';
import { fontSizes } from '@/ui/theme/font';
import { numUtils } from '@unisat/base-utils';
import { KeystoneSignEnum } from '@unisat/keyring-service/types';
import {
  AccountSignMethod,
  getInvalidSighashInputIndexes,
  getSighashAllAnyoneCanPayInputIndexes,
  getSighashNoneInputIndexes,
  getSighashSingleInputIndexes
} from '@unisat/wallet-shared';
import {
  PsbtLocalInfo,
  SignPsbtProps,
  useBTCUnit,
  useCurrentAccountCapabilities,
  useI18n,
  useSignPsbtLogic,
  useTools
} from '@unisat/wallet-state';

import ActionOverviewSection from './components/ActionOverviewSection';
import AssetOverviewSection from './components/AssetOverviewSection';
import { InputsList } from './components/InputsList';
import MultiSignDisclaimerModal from './components/MultiSignDisclaimerModal';
import { OutputsList } from './components/OutputsList';
import PsbtDataSection from './components/PsbtDataSection';
import { SignPsbtSection } from './components/Section';
import { SignBundle } from './components/SignBundle';
import { SignProgress } from './components/SignProgress';
import { getIncrementalListResetKey } from './components/useIncrementalList';

const ITEM_HEIGHT = 72 + 8; // item height + margin top

function TransactionItem(
  {
    index,
    buttonText,
    buttonPreset,
    psbtInfo,
    onClick
  }: {
    index: number;
    buttonText: string;
    buttonPreset: string;
    psbtInfo?: PsbtLocalInfo;
    onClick: () => void;
  },
  ref: any
) {
  const { t } = useI18n();
  const btcUnit = useBTCUnit();
  return (
    <Card style={{ height: ITEM_HEIGHT - 8, marginTop: 8 }}>
      <Row justifyBetween fullX itemsCenter>
        <Column gap="zero" style={{ flex: 1, minWidth: 0 }}>
          <Text text={`${t('transaction')} ${index + 1}`} preset="bold" />
          {psbtInfo && !psbtInfo.parseError ? (
            <Row gap="sm" itemsCenter style={{ flexWrap: 'wrap' }}>
              <Text text={`${t('inputs')}: ${psbtInfo.inputCount}`} size="xs" color="textDim" />
              <Text text={`${t('outputs')}: ${psbtInfo.outputCount}`} size="xs" color="textDim" />
              <Row>
                {psbtInfo.feeRate !== '-' && <Text text={`${psbtInfo.feeRate} sat/vB`} size="xs" color="textDim" />}
                {psbtInfo.isCompleted && psbtInfo.fee > 0 && (
                  <Text text={`${numUtils.satoshisToAmount(psbtInfo.fee)} ${btcUnit}`} size="xs" color="textDim" />
                )}
                <BtcUsd sats={psbtInfo.fee} size="xs" />
              </Row>
              {psbtInfo.hasSighashNone && <Text text="SIGHASH_NONE" size="xs" color="red" />}
              {psbtInfo.hasSighashSingle && <Text text="SIGHASH_SINGLE" size="xs" color="warning" />}
            </Row>
          ) : psbtInfo?.parseError ? (
            <Text text={t('parse_error')} size="xs" color="red" />
          ) : null}
        </Column>
        <Button
          preset={buttonPreset as any}
          textStyle={{ fontSize: fontSizes.sm }}
          text={buttonText}
          onClick={onClick}
          style={{ width: 80, height: 25 }}
        />
      </Row>
    </Card>
  );
}

export default function SignPsbt(props: SignPsbtProps) {
  const accountCapabilities = useCurrentAccountCapabilities();
  const tools = useTools();
  const isReadonlySigning = accountCapabilities.signMethod === AccountSignMethod.External;
  const {
    showLoading,
    isPsbtRiskPopoverVisible,
    contractPopoverData,
    setContractPopoverData,

    t,
    brc20PriceMap,
    runesPriceMap,
    session,

    // data
    toSignDatas,
    currentToSignData,
    currentDecodedPsbt,
    readonlySignedPsbtHex,
    setReadonlySignedPsbtHex,

    // signing state
    isKeystoneSigning,
    isColdWalletSigning,
    showMultiSignView,

    disclaimerVisible,
    localPsbtSummary,
    quickSignProgress,
    bundle,
    isBundleReview,

    // state
    isAllSigned,
    signedCount,
    multiSignList,

    isValid,
    networkFee,
    hasRisk,
    showFeeSection,
    isScammer,
    canSign,
    allowQuickMultiSign,

    // actions
    onClickBack,
    onClickSign,
    onQuickMultiSign,
    onTryMultiSign,
    onTrustSite,

    onKeystoneSigningSuccess,
    onKeystoneSigningBack,

    onColdWalletSigningSuccess,
    onColdWalletSigningBack,

    onRiskPopoverConfirm,
    onRiskPopoverClose,

    onDisclaimerModalClose
  } = useSignPsbtLogic(props as any);
  let header = props.header;

  const isValidData = isValid && currentDecodedPsbt;
  const sighashSingleInputIndexes =
    currentDecodedPsbt && currentToSignData
      ? getSighashSingleInputIndexes(currentToSignData, currentDecodedPsbt.inputInfos)
      : [];
  const sighashNoneInputIndexes =
    currentDecodedPsbt && currentToSignData
      ? getSighashNoneInputIndexes(currentToSignData, currentDecodedPsbt.inputInfos)
      : [];
  const sighashAllAnyoneCanPayInputIndexes =
    currentDecodedPsbt && currentToSignData
      ? getSighashAllAnyoneCanPayInputIndexes(currentToSignData, currentDecodedPsbt.inputInfos)
      : [];
  const invalidSighashInputIndexes =
    currentDecodedPsbt && currentToSignData
      ? getInvalidSighashInputIndexes(currentToSignData, currentDecodedPsbt.inputInfos)
      : [];
  const listResetKey = getIncrementalListResetKey(currentToSignData?.psbtHex || '');

  const ForwardTransactionItem = forwardRef(TransactionItem);
  const refList = useRef<ListRef>(null);
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (refList.current && signedCount >= 1) {
        refList.current?.scrollTo({ key: 'psbt_' + (signedCount - 1), align: 'top' });
      }
    });

    return () => clearTimeout(timeoutId);
  }, [signedCount]);

  if (!header && session) {
    header = (
      <Header>
        <WebsiteBar session={session} />
      </Header>
    );
  }

  // condition render
  if (quickSignProgress) {
    return (
      <Layout>
        <SignProgress title={t('sign_bundle_signing')} progress={quickSignProgress} />
      </Layout>
    );
  }

  if (showLoading) {
    return <LoadingPage />;
  }

  if (isScammer) {
    return <PhishingDetection handleCancel={onClickBack} />;
  }

  if (isKeystoneSigning && currentToSignData) {
    return (
      <KeystoneSignScreen
        type={KeystoneSignEnum.PSBT}
        data={currentToSignData.psbtHex}
        isFinalize={currentToSignData.autoFinalized !== false}
        onSuccess={onKeystoneSigningSuccess}
        onBack={onKeystoneSigningBack}
      />
    );
  }

  // cold-wallet signing
  if (isColdWalletSigning && currentToSignData) {
    return (
      <ColdWalletSignPsbt
        psbtHex={currentToSignData.psbtHex}
        onSuccess={onColdWalletSigningSuccess}
        onCancel={onColdWalletSigningBack}
        header={header}
      />
    );
  }

  if (showMultiSignView && isBundleReview) {
    return (
      <SignBundle header={header} bundle={bundle} items={multiSignList} onReject={onClickBack} />
    );
  }

  if (showMultiSignView) {
    const SUMMARY_HEIGHT = localPsbtSummary ? 72 : 0;
    const layoutHeight = Math.ceil((window.innerHeight - 64 - SUMMARY_HEIGHT) / ITEM_HEIGHT) * ITEM_HEIGHT;

    const hasSighashNoneRisk = localPsbtSummary?.hasSighashNone;
    const hasSighashSingle = localPsbtSummary?.hasSighashSingle;
    const hasParseError = localPsbtSummary && localPsbtSummary.parseErrorCount > 0;

    return (
      <Layout>
        {header}
        <Content>
          <Text text={t('sign_multiple_transactions')} preset="title-bold" textCenter mt="lg" />

          {localPsbtSummary && (
            <Card
              style={{
                marginTop: 8,
                padding: '8px 12px',
                borderColor: hasSighashNoneRisk || hasParseError ? '#ff4d4f' : hasSighashSingle ? '#F4B62C' : '#2C2C2C',
                borderWidth: 1,
                background: '#1A1A1A'
              }}
            >
              <Row justifyBetween fullX>
                <Column>
                  <Text text={`${t('transaction_count')}: ${toSignDatas.length}`} size="xs" color="textDim" />
                </Column>
                <Row gap="sm" itemsCenter style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {hasSighashNoneRisk && <Text text="🚫 SIGHASH_NONE" size="xs" color="red" />}
                  {hasSighashSingle && <Text text="SIGHASH_SINGLE" size="xs" color="warning" />}
                  {hasParseError && <Text text={`🚫 ${t('parse_error')}`} size="xs" color="red" />}
                </Row>
              </Row>
            </Card>
          )}

          <VirtualList
            data={multiSignList}
            data-id="list"
            height={layoutHeight}
            itemHeight={ITEM_HEIGHT}
            itemKey={(item) => 'psbt_' + item.index}
            ref={refList}
          >
            {(item, index) => (
              <ForwardTransactionItem
                buttonText={item.buttonText}
                buttonPreset={item.buttonPreset}
                psbtInfo={item.psbtInfo}
                onClick={item.onClick}
                index={index}
              />
            )}
          </VirtualList>
        </Content>

        <Footer>
          <Row full>
            <Button preset="default" text={t('reject_all')} onClick={onClickBack} full />

            <Button
              preset="primary"
              text={isAllSigned ? t('submit') : `(${signedCount}/${toSignDatas.length}) ${t('signed')}`}
              onClick={() => {
                onTryMultiSign();
              }}
              icon={allowQuickMultiSign ? undefined : 'alert'}
              disabled={!canSign}
              full
            />
          </Row>
        </Footer>

        {disclaimerVisible && (
          <MultiSignDisclaimerModal
            txCount={toSignDatas.length}
            onContinue={(trustSite) => {
              if (trustSite) onTrustSite();
              onQuickMultiSign();
            }}
            onClose={onDisclaimerModalClose}
          />
        )}
      </Layout>
    );
  }

  return (
    <Layout>
      {header}
      <Content>
        <Column gap="xl">
          <ActionOverviewSection
            decodedPsbt={currentDecodedPsbt}
            action={currentToSignData.action!}
            toSignData={currentToSignData}
          />

          <AssetOverviewSection
            decodedPsbt={currentDecodedPsbt}
            runesPriceMap={runesPriceMap}
            brc20PriceMap={brc20PriceMap}
            networkFee={networkFee}
            sighashSingleInputIndexes={sighashSingleInputIndexes}
            sighashNoneInputIndexes={sighashNoneInputIndexes}
            sighashAllAnyoneCanPayInputIndexes={sighashAllAnyoneCanPayInputIndexes}
            invalidSighashInputIndexes={invalidSighashInputIndexes}
          />
          <SignPsbtSection title={t('transaction_details')}>
            {isValidData && (
              <Column gap="md" mt="zero">
                <InputsList
                  decodedPsbt={currentDecodedPsbt}
                  toSignData={currentToSignData}
                  runesPriceMap={runesPriceMap}
                  resetKey={listResetKey}
                  setContractPopoverData={setContractPopoverData}
                />

                <OutputsList
                  decodedPsbt={currentDecodedPsbt}
                  toSignData={currentToSignData}
                  runesPriceMap={runesPriceMap}
                  resetKey={listResetKey}
                  setContractPopoverData={setContractPopoverData}
                />
              </Column>
            )}
          </SignPsbtSection>

          {/* PSBT data */}
          <PsbtDataSection toSignData={currentToSignData} />

          {isReadonlySigning && (
            <SignPsbtSection title={t('readonly_signing')}>
              <Card>
                <Column gap="sm" fullX>
                  <Text text={`1. ${t('readonly_signing_copy_step')}`} color="textDim" />

                  <Button
                    preset="defaultV2"
                    onClick={() => {
                      tools.copyToClipboard(
                        JSON.stringify([
                          currentToSignData.psbtHex,
                          {
                            autoFinalized: currentToSignData.autoFinalized !== false,
                            toSignInputs: currentToSignData.toSignInputs
                          }
                        ])
                      );
                    }}
                    text={t('readonly_signing_copy_button')}
                  />
                </Column>
              </Card>
              <Card>
                <Column gap="sm" fullX>
                  <Text text={`2. ${t('readonly_signing_paste_step')}`} color="textDim" />
                  <Input
                    preset="text"
                    placeholder={t('readonly_signing_paste_placeholder')}
                    value={readonlySignedPsbtHex}
                    onChange={(e) => {
                      setReadonlySignedPsbtHex(e.target.value.trim());
                    }}
                    data-testid="readonly-signed-psbt-input"
                  />
                </Column>
              </Card>
            </SignPsbtSection>
          )}
        </Column>
      </Content>

      {/* footer buttons */}
      <Footer>
        <Row full>
          <Button
            preset="default"
            text={t('reject')}
            onClick={onClickBack}
            full
            data-testid="sign-psbt-reject-button"
          />
          <Button
            preset="primary"
            icon={hasRisk ? 'risk' : undefined}
            text={t('sign')}
            onClick={onClickSign}
            disabled={!isValid || !canSign}
            full
            data-testid="sign-psbt-button"
          />
        </Row>
      </Footer>

      {/* popup component */}
      {isPsbtRiskPopoverVisible && (
        <SignPsbtWithRisksPopover
          decodedPsbt={currentDecodedPsbt}
          onClose={onRiskPopoverClose}
          onConfirm={onRiskPopoverConfirm}
        />
      )}

      {contractPopoverData && (
        <ContractPopover contract={contractPopoverData} onClose={() => setContractPopoverData(undefined)} />
      )}
    </Layout>
  );
}
