'use client';

import Link from 'next/link';
import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useRouter } from 'next/navigation';
import { type Permission, ADMIN_ROLE_LABELS } from '@/types';
import clsx from 'clsx';

interface NavItem {
  href: string;
  label: string;
  icon: string;
  permission?: Permission;
  /** 묶음 이름. */
  section: string;
}

// 2026-12-18 메뉴 48개·9묶음을 5묶음으로 줄였다. 비슷한 화면은 한 페이지의
// 탭으로 합쳤고(지표·자리·안전), 한 번 쓰고 끝난 행사용·몇 달째 안 연 화면은
// 아래 '보관'으로 내렸다 — 지우지는 않아서 주소는 그대로 살아 있다.
//
// 묶는 기준은 화면 이름이 아니라 **언제 쓰는가**다. 숫자를 볼 때, 사람을
// 데려올 때, 자리를 열 때, 사람·사고를 볼 때, 평소엔 안 여는 것.

const navItems: NavItem[] = [
  // 매일 여는 숫자.
  { href: '/dashboard', label: '대시보드', icon: '📊', section: '지표' },
  { href: '/dashboard/metrics', label: '지표', icon: '📈', section: '지표' },

  // 사람을 데려오는 일.
  { href: '/dashboard/signup-sources', label: '가입 유입', icon: '🧲', section: '유입·마케팅' },
  { href: '/dashboard/dream-report', label: '꿈 리포트', icon: '🌱', section: '유입·마케팅' },
  { href: '/dashboard/marketing', label: '마케팅 운영', icon: '📣', section: '유입·마케팅' },
  { href: '/dashboard/social', label: '인스타·스레드', icon: '🧵', section: '유입·마케팅', permission: 'manageUsers' },
  { href: '/dashboard/onboarding', label: '온보딩 드롭오프', icon: '🪜', section: '유입·마케팅' },
  { href: '/dashboard/identity', label: 'NICE 본인확인', icon: '🪪', section: '유입·마케팅' },
  { href: '/dashboard/churn-surveys', label: '탈퇴 사유', icon: '🚪', section: '유입·마케팅' },

  // 실제로 만나게 하는 일 — 이 앱의 본론.
  { href: '/dashboard/seats', label: '자리', icon: '🫖', section: '자리' },
  { href: '/dashboard/outings', label: '갈 곳', icon: '🧭', section: '자리' },

  // 누가 있고 무엇을 올렸나, 그리고 사고가 났을 때.
  { href: '/dashboard/users', label: '사용자 관리', icon: '👥', section: '사람·안전', permission: 'viewUsers' },
  { href: '/dashboard/circles', label: '모임 관리', icon: '🌿', section: '사람·안전' },
  { href: '/dashboard/posts', label: '전체 게시물', icon: '📸', section: '사람·안전' },
  { href: '/dashboard/stories', label: '사연 투고', icon: '✍️', section: '사람·안전' },
  { href: '/dashboard/conversations', label: '대화', icon: '💬', section: '사람·안전' },
  { href: '/dashboard/safety', label: '안전', icon: '🛟', section: '사람·안전' },
  { href: '/dashboard/wellbeing', label: '웰빙 확인', icon: '🌱', section: '사람·안전' },
  { href: '/dashboard/support', label: '고객 문의', icon: '🎧', section: '사람·안전' },
  { href: '/dashboard/admin-dms', label: '어드민 DM', icon: '✉️', section: '사람·안전' },
  { href: '/dashboard/announcements', label: '공지사항', icon: '📢', section: '사람·안전', permission: 'manageCircles' },
  { href: '/dashboard/delete-requests', label: '계정 삭제 요청', icon: '🗑️', section: '사람·안전' },
  { href: '/dashboard/ai-review', label: 'AI 검수', icon: '🧠', section: '사람·안전' },

  // 평소엔 볼 일 없는 것들.
  { href: '/dashboard/gyeolq-bank', label: '결큐 질문 관리', icon: '📝', section: '시스템' },
  { href: '/dashboard/data-collection', label: '결큐 인사이트', icon: '🌱', section: '시스템' },
  { href: '/dashboard/health', label: '백엔드 상태', icon: '💚', section: '시스템' },
  { href: '/dashboard/sync-failures', label: '싱크 실패', icon: '🔁', section: '시스템' },
  { href: '/dashboard/data-maintenance', label: '데이터 유지보수', icon: '🧹', section: '시스템', permission: 'manageUsers' },
  { href: '/dashboard/admins', label: '관리자 계정', icon: '🔑', section: '시스템', permission: 'manageAdmins' },
];

// 메뉴에서 뺐지만 주소는 살아 있는 화면. 기본 접힘, 눌러 펼친다.
const archivedItems: NavItem[] = [
  { href: '/dashboard/sadon-event', label: '10월 31일 자리 신청', icon: '💌', section: '보관' },
  { href: '/dashboard/moim-builder', label: '티타임 편성 (QA)', icon: '🪑', section: '보관' },
  { href: '/dashboard/briefing', label: '사업계획·IP 브리핑', icon: '📑', section: '보관' },
  { href: '/dashboard/docs', label: '문서 허브', icon: '📚', section: '보관' },
  { href: '/dashboard/gyeol', label: '결 유형 테스트', icon: '🍵', section: '보관' },
  { href: '/dashboard/needs', label: '니즈 설문 (옛 /needs·/enjoy)', icon: '🧭', section: '보관' },
  { href: '/dashboard/matching', label: '매칭 모니터링', icon: '💞', section: '보관' },
  { href: '/dashboard/waves', label: '웨이브', icon: '👋', section: '보관' },
];

function isActivePath(pathname: string, href: string) {
  return href === '/dashboard' ? pathname === '/dashboard' : pathname.startsWith(href);
}

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function Sidebar({ isOpen, onClose }: SidebarProps) {
  const pathname = usePathname();
  const { signOut, user, role, can } = useAuth();
  const router = useRouter();
  const [archiveOpen, setArchiveOpen] = useState(false);

  const handleSignOut = async () => {
    await signOut();
    router.replace('/login');
  };

  const visibleItems = navItems.filter((item) => !item.permission || can(item.permission));

  // 보관 화면에 들어와 있으면 접혀 있어도 펼쳐 보여 준다 — 어디 있는지 알아야 하니까.
  const inArchive = archivedItems.some((item) => isActivePath(pathname, item.href));
  const showArchive = archiveOpen || inArchive;

  const renderItem = (item: NavItem) => {
    const isActive = isActivePath(pathname, item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={onClose}
        className={clsx(
          'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors',
          isActive
            ? 'bg-green-50 text-green-700'
            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
        )}
      >
        <span className="text-base leading-none">{item.icon}</span>
        {item.label}
      </Link>
    );
  };

  const content = (
    <aside className="w-64 bg-white flex flex-col h-full border-r border-gray-200">
      {/* Logo */}
      <div className="p-5 border-b border-gray-100 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-green-100 rounded-xl flex items-center justify-center">
            <span className="text-lg">🍵</span>
          </div>
          <div>
            <p className="font-bold text-gray-900 text-sm">티타</p>
            <p className="text-xs text-gray-500">관리자 대시보드</p>
          </div>
        </div>
        {/* Close button — mobile only */}
        <button
          onClick={onClose}
          className="md:hidden p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 transition-colors"
          aria-label="메뉴 닫기"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Nav */}
      <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
        {visibleItems.map((item, i) => {
          // 다섯 묶음은 접지 않는다. 접어 두면 원하는 메뉴가 어디 있는지 매번
          // 열어봐야 해서 더 느리다(2026-08-08에 접었다가 되돌림). 헤더만 둔다.
          const showHeader = item.section !== visibleItems[i - 1]?.section;
          return (
            <div key={item.href}>
              {showHeader && (
                <p className={clsx('px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-gray-400', i > 0 && 'mt-4')}>
                  {item.section}
                </p>
              )}
              {renderItem(item)}
            </div>
          );
        })}

        {/* 보관 — 기본 접힘 */}
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setArchiveOpen((v) => !v)}
            aria-expanded={showArchive}
            className="flex w-full items-center justify-between px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-gray-400 hover:text-gray-600"
          >
            <span>보관 · {archivedItems.length}</span>
            <span className="text-[10px]">{showArchive ? '▾' : '▸'}</span>
          </button>
          {showArchive && (
            <div className="space-y-0.5">
              {archivedItems.map(renderItem)}
              <p className="px-3 pt-1 text-[11px] leading-relaxed text-gray-400">
                메뉴에서 뺀 화면. 주소는 그대로 살아 있어요.
              </p>
            </div>
          )}
        </div>
      </nav>

      {/* User + logout */}
      <div className="p-3 border-t border-gray-100">
        <div className="flex items-center gap-2.5 mb-2 px-2">
          <div className="w-7 h-7 rounded-full bg-green-100 flex items-center justify-center text-xs font-bold text-green-700 flex-shrink-0">
            {user?.email?.[0]?.toUpperCase() ?? 'A'}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-gray-900 truncate">{user?.email}</p>
            <p className="text-xs text-gray-500">{role ? ADMIN_ROLE_LABELS[role] : '관리자'}</p>
          </div>
        </div>
        <button
          onClick={handleSignOut}
          className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-xl transition-colors"
        >
          <span>🚪</span>
          로그아웃
        </button>
      </div>
    </aside>
  );

  return (
    <>
      {/* Mobile: backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {/* Mobile: slide-in drawer */}
      <div
        className={clsx(
          'fixed inset-y-0 left-0 z-50 transition-transform duration-300 ease-in-out md:hidden',
          isOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        {content}
      </div>

      {/* Desktop: static sidebar */}
      <div className="hidden md:flex md:w-64 md:flex-shrink-0 md:flex-col md:min-h-screen">
        {content}
      </div>
    </>
  );
}
