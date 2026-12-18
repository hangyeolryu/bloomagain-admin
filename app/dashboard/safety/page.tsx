'use client';

// 안전 — 안전 센터·신고·의심 메시지·관리자 알림·보안 이벤트를 한 페이지의
// 탭으로. 2026-12-18 어드민 메뉴를 줄이면서 합쳤다. 평소엔 첫 탭(안전 센터)만
// 보면 되고, '처리 필요'에 뜬 것만 다음 탭에서 손본다. 각 탭의 내용은 옛
// 페이지 그대로(_tabs/)이고, 옛 주소는 해당 탭으로 리다이렉트한다.

import Header from '@/components/layout/Header';
import PageTabs from '@/components/layout/PageTabs';
import OverviewTab from './_tabs/OverviewTab';
import ReportsTab from './_tabs/ReportsTab';
import MessagesTab from './_tabs/MessagesTab';
import AlertsTab from './_tabs/AlertsTab';
import SecurityTab from './_tabs/SecurityTab';

export default function SafetyPage() {
  return (
    <div>
      <Header title="안전" subtitle="평소엔 안전 센터만 보세요 — '처리 필요'에 뜬 것만 손보면 됩니다" />
      <PageTabs
        tabs={[
          { key: 'overview', label: '안전 센터', icon: '🛟', render: () => <OverviewTab /> },
          {
            key: 'reports',
            label: '신고',
            icon: '🚨',
            hint: '사용자 및 모임 신고 처리. 사람이 신고한 건이라 AI 초안을 보고 조치/기각을 정합니다.',
            render: () => <ReportsTab />,
          },
          {
            key: 'messages',
            label: '의심 메시지',
            icon: '🚫',
            hint: '채팅 메시지 필터 로그. AI가 이미 차단/경고한 것이라 과·소차단 감사용입니다.',
            render: () => <MessagesTab />,
          },
          {
            key: 'alerts',
            label: '관리자 알림',
            icon: '🔔',
            hint: '시스템 알림. 대부분 훑어보기, 이미지 차단만 가끔 확인합니다.',
            render: () => <AlertsTab />,
          },
          {
            key: 'security',
            label: '보안 이벤트',
            icon: '🛡️',
            hint: 'Dasibom 보안 시스템 로그 (L1/L2/L3). 보안 엔진이 이미 조치한 기록입니다.',
            render: () => <SecurityTab />,
          },
        ]}
      />
    </div>
  );
}
