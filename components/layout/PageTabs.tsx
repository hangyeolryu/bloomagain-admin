'use client';

// 합친 페이지의 탭 — 지표·자리·안전처럼 비슷한 화면 여러 개를 한 주소 아래
// 묶을 때 쓴다. 어느 탭인지는 ?tab= 으로 들고 있어서 북마크·뒤로가기가 되고,
// 옛 주소(/dashboard/stats 등)는 그 탭으로 리다이렉트하면 된다.
//
// 한 번 연 탭은 숨기기만 하고 내리지 않는다 — 탭마다 집계를 새로 읽는데,
// 왔다 갔다 할 때마다 다시 기다리게 하면 합친 의미가 없다.

import { Suspense, useCallback, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import clsx from 'clsx';

export interface PageTab {
  key: string;
  label: string;
  icon?: string;
  /** 탭 아래 한 줄 설명. 옛 페이지의 부제를 옮겨 둔다. */
  hint?: string;
  render: () => ReactNode;
}

function TabbedBody({ tabs, param = 'tab' }: { tabs: PageTab[]; param?: string }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const fallback = tabs[0].key;
  const raw = searchParams.get(param);
  const active = tabs.some((t) => t.key === raw) ? (raw as string) : fallback;

  // 한 번 연 탭들. 탭을 누를 때 적어 두고, 지금 탭은 항상 포함한다 —
  // 렌더 중에 상태를 안 바꾸려고 합집합으로 계산한다.
  const [seen, setSeen] = useState<string[]>([]);
  const visited = new Set([...seen, active]);

  const select = useCallback(
    (key: string) => {
      setSeen((prev) => (prev.includes(active) ? prev : [...prev, active]));
      const next = new URLSearchParams(searchParams.toString());
      if (key === fallback) next.delete(param);
      else next.set(param, key);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [active, searchParams, router, pathname, param, fallback],
  );

  const current = tabs.find((t) => t.key === active) ?? tabs[0];

  return (
    <div>
      <div
        role="tablist"
        className="mb-5 flex gap-1 overflow-x-auto border-b border-gray-200"
      >
        {tabs.map((t) => {
          const isActive = t.key === active;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => select(t.key)}
              className={clsx(
                '-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'border-green-600 text-green-700'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-800',
              )}
            >
              {t.icon && <span className="text-base leading-none">{t.icon}</span>}
              {t.label}
            </button>
          );
        })}
      </div>
      {current.hint && <p className="-mt-2 mb-5 text-sm text-gray-500">{current.hint}</p>}
      {tabs.map((t) =>
        visited.has(t.key) ? (
          <div key={t.key} hidden={t.key !== active}>
            {t.render()}
          </div>
        ) : null,
      )}
    </div>
  );
}

/**
 * useSearchParams는 정적 프리렌더 때 Suspense 경계가 있어야 빌드가 통과한다.
 * 그래서 탭 본체를 Suspense로 감싼 이 컴포넌트만 밖에 내놓는다.
 */
export default function PageTabs(props: { tabs: PageTab[]; param?: string }) {
  return (
    <Suspense fallback={<div className="h-10" />}>
      <TabbedBody {...props} />
    </Suspense>
  );
}
