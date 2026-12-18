import { redirect } from 'next/navigation';

// 2026-12-18 자리 페이지의 탭으로 합쳤다. 옛 북마크가 깨지지 않게 넘겨 준다.
export default function Page() {
  redirect('/dashboard/seats?tab=signups');
}
