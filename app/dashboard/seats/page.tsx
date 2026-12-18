'use client';

// 자리 — 티타임 자리 관리·신청 명단·결모임 자리표·장소 대장·지역 밀집도를
// 한 페이지의 탭으로. 2026-12-18 어드민 메뉴를 줄이면서 합쳤다. 자리를
// 만드는 곳(titatime)과 신청을 보는 곳(teatime)이 갈려 있어 서로 못 찾던
// 문제도 이걸로 끝. 각 탭의 내용은 옛 페이지 그대로(_titatime/ 등)이고,
// 옛 주소는 해당 탭으로 리다이렉트한다.

import Header from '@/components/layout/Header';
import PageTabs from '@/components/layout/PageTabs';
import ManageTab from './_titatime/ManageTab';
import SignupsTab from './_teatime/SignupsTab';
import MoimTab from './_moim/MoimTab';
import VenuesTab from './_venues/VenuesTab';
import DensityTab from './_density/DensityTab';

export default function SeatsPage() {
  return (
    <div>
      <Header title="자리" subtitle="자리를 열고, 누가 신청했는지 보고, 참석을 체크한다" />
      <PageTabs
        tabs={[
          {
            key: 'manage',
            label: '자리 관리',
            icon: '🫖',
            hint: '열린 자리와 신청 현황. 참석 체크·확인 문자·자리 열기와 고치기는 여기서.',
            render: () => <ManageTab />,
          },
          {
            key: 'signups',
            label: '신청 명단',
            icon: '📋',
            hint: '날짜가 확정된 티타임에 실제로 신청한 분들. 장소 확정·문자 안내에 쓰세요.',
            render: () => <SignupsTab />,
          },
          {
            key: 'moim',
            label: '결모임 자리표',
            icon: '🎟️',
            hint: '자리표 수요와 자동 조립 성사 현황.',
            render: () => <MoimTab />,
          },
          {
            key: 'venues',
            label: '장소 대장',
            icon: '📍',
            hint: '자리를 여는 재료. 한 번 적어두면 다음 자리는 날짜만 정하면 됩니다.',
            render: () => <VenuesTab />,
          },
          {
            key: 'density',
            label: '지역 밀집도',
            icon: '🗺️',
            hint: '도시·구 단위의 사용자/모임/일정 집계. 콜드스타트 지역을 찾아 모객 지역을 정하는 데 쓰세요.',
            render: () => <DensityTab />,
          },
        ]}
      />
    </div>
  );
}
