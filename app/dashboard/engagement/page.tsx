import { redirect } from 'next/navigation';

// 2026-12-18 지표 페이지의 탭으로 합쳤다. 옛 북마크가 깨지지 않게 넘겨 준다.
export default function Page() {
  redirect('/dashboard/metrics?tab=engagement');
}
