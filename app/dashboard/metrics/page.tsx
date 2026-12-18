'use client';

// 지표 — 성장 통계·사용 분석·사용자 패턴·참여도를 한 페이지의 탭으로.
// 2026-12-18 어드민 메뉴를 48개에서 줄이면서 합쳤다. 각 탭의 내용은 옛
// 페이지 그대로이고(_tabs/), 옛 주소는 해당 탭으로 리다이렉트한다.

import Header from '@/components/layout/Header';
import PageTabs from '@/components/layout/PageTabs';
import StatsTab from './_tabs/StatsTab';
import UsageTab from './_tabs/UsageTab';
import PatternsTab from './_tabs/PatternsTab';
import EngagementTab from './_tabs/EngagementTab';

export default function MetricsPage() {
  return (
    <div>
      <Header title="지표" subtitle="몇 명이 왔고, 어떻게 쓰고, 누가 나오는가" />
      <PageTabs
        tabs={[
          {
            key: 'growth',
            label: '성장 통계',
            icon: '📈',
            hint: '본인인증 완료 유저 기준. 가입·활성·생존율·코호트.',
            render: () => <StatsTab />,
          },
          {
            key: 'usage',
            label: '사용 분석',
            icon: '🔎',
            hint: '사용이 어디서 끊기는지, 그 지점을 어떻게 고치면 되는지. 숫자는 각 상세 화면과 같은 집계입니다.',
            render: () => <UsageTab />,
          },
          {
            key: 'patterns',
            label: '사용자 패턴',
            icon: '🕰️',
            hint: '앱 하트비트(activity_daily) 기준 — 얼마나 자주, 언제, 무엇을 하러 오는가.',
            render: () => <PatternsTab />,
          },
          {
            key: 'engagement',
            label: '참여도',
            icon: '👀',
            hint: '눈팅만 하는 분과 나오시는 분.',
            render: () => <EngagementTab />,
          },
        ]}
      />
    </div>
  );
}
