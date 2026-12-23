'use client';

// Meta 로그인 창에서 돌아오는 곳. 이 주소가 Meta 앱에 등록된 리디렉션 URI라
// 경로를 옮기면 연결이 전부 막힌다(functions/social_logic.js REDIRECT_URI와 같아야 한다).

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { callSocial, errorText, type SocialResult } from '@/lib/social';

// 승인 코드는 한 번만 쓸 수 있다. 개발 모드가 effect를 두 번 돌려도 요청은 한 번만.
let once: Promise<SocialResult> | null = null;

function finish(): Promise<SocialResult> {
  const q = new URLSearchParams(window.location.search);
  const code = q.get('code');
  const state = q.get('state');
  // 코드가 주소창·방문 기록에 남지 않게 바로 지운다.
  window.history.replaceState(null, '', window.location.pathname);
  if (!code || !state) return Promise.reject(new Error('연결을 취소했거나 승인되지 않았어요.'));
  return callSocial('connectFinish', { code, state });
}

export default function SocialCallbackPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    once = once ?? finish();
    once
      .then((r) => {
        once = null;
        if (alive) router.replace(`/dashboard/social?connected=${r.platform}`);
      })
      .catch((e) => {
        once = null;
        if (alive) setError(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [router]);

  return (
    <div className="mx-auto max-w-lg rounded-xl border border-gray-200 bg-white p-8 text-center">
      {error ? (
        <>
          <p className="font-semibold text-gray-900">연결하지 못했어요</p>
          <p className="mt-2 text-sm text-red-700">{error}</p>
          <Link
            href="/dashboard/social"
            className="mt-5 inline-block rounded-lg bg-green-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-800"
          >
            돌아가서 다시 연결하기
          </Link>
        </>
      ) : (
        <p className="text-sm text-gray-600">연결을 마무리하고 있어요…</p>
      )}
    </div>
  );
}
