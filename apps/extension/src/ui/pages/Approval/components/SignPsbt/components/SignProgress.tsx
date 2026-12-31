import { Content, Text } from '@/ui/components';
import { colors } from '@/ui/theme/colors';
import { SignBundleProgress, useI18n } from '@unisat/wallet-state';

const SIZE = 132;
const STROKE_WIDTH = 8;
const $circle = {
  cx: SIZE / 2,
  cy: SIZE / 2,
  r: (SIZE - STROKE_WIDTH) / 2,
  fill: 'none',
  strokeWidth: STROKE_WIDTH
};

export function SignProgress({ title, progress: { done, total } }: { title: string; progress: SignBundleProgress }) {
  const { t } = useI18n();
  return (
    <Content preset="middle">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        style={{ display: 'grid', placeItems: 'center' }}
      >
        <svg width={SIZE} height={SIZE} style={{ gridArea: '1 / 1', transform: 'rotate(-90deg)' }}>
          <circle {...$circle} stroke={colors.border2} />
          {done > 0 && (
            <circle
              {...$circle}
              stroke={colors.primary}
              strokeLinecap="round"
              pathLength={total}
              strokeDasharray={total}
              strokeDashoffset={total - done}
              style={{ transition: 'stroke-dashoffset 0.2s ease-out' }}
            />
          )}
        </svg>
        <Text
          text={t('sign_bundle_progress', { done, total })}
          preset="title-bold"
          color="white"
          style={{ gridArea: '1 / 1' }}
        />
      </div>
      <Text text={title} preset="title-bold" color="white" textCenter mt="lg" />
    </Content>
  );
}
