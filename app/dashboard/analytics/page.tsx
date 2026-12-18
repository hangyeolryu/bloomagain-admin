'use client';

// 사용 분석 — 사람들이 앱을 어떻게 쓰는지 보고, 어디를 고칠지 정한다.
//
// 위 "고칠 곳"은 패턴·참여·가입 직후·설문·결큐·웨이브·갈 곳·탈퇴에서
// 끊기는 지점만 골라, 그 지점에서 바꿀 화면을 적는다.
// 아래 숫자는 그 화면들의 집계 함수를 그대로 부른다. 정의를 다시 쓰면
// 상세 화면과 이 페이지가 다른 말을 하게 된다.

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import Header from '@/components/layout/Header';
import StatWarnings, { type StatWarning } from '@/components/ui/StatWarnings';
import { db } from '@/lib/firebase';
import {
  getActivityPatterns,
  getActivationFunnel,
  getDataCollectionStats,
  getGyeolStats,
  getMatchingStats,
  getNeedsStats,
  getOnboardingFunnel,
  getOutingFunnel,
  gyeolTypeLabel,
  GYEOL_COMFORT_LABELS,
  NEEDS_LABELS,
  ENJOY_LABELS,
  type ActivityPatterns,
  type ActivationFunnel,
  type DataCollectionStats,
  type GyeolStats,
  type MatchingStats,
  type NeedsDay,
  type NeedsStats,
  type OnboardingFunnel,
  type OutingFunnelRow,
} from '@/lib/firestore';
import QUESTIONS from '@/lib/gyeolq-questions-full.json';

const DOW = ['일', '월', '화', '수', '목', '금', '토'];

const ACQ_LABELS: Record<string, string> = {
  band: '네이버 밴드',
  kakao: '카카오톡',
  danggeun: '당근',
  youtube: '유튜브',
  instagram: '인스타그램',
  threads: '스레드',
  search: '검색',
  friend: '지인 추천',
  offline: '오프라인',
  other: '기타',
};

type Load<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

type EngRow = {
  segment: 'engaged' | 'tried' | 'lurker' | 'dormant';
};
type EngSegment = {
  key: EngRow['segment'];
  label: string;
  count: number;
  avgGyeolq: number;
  avgSeatViews: number;
  avgMsgs: number;
};
type EngTrait = {
  tag: string;
  questionId: string;
  lift: number;
};
type EngagementPayload = {
  total: number;
  dormantDays: number;
  segments: EngSegment[];
  traits: Partial<Record<EngRow['segment'], EngTrait[]>>;
};

type ChurnSummary = {
  total: number;
  reasons: { code: string; label: string; count: number }[];
  buckets: { label: string; count: number; top: string | null }[];
};

type OutingView = {
  open: number;
  tap: number;
  want: number;
  closes: number;
  acted: number;
  chips: { label: string; count: number }[];
};

type Bank = { id: number; question_text: string; options: { text: string; tags: string[] }[] }[];

function answerText(questionId: string, tag: string): string | null {
  const q = (QUESTIONS as Bank).find((x) => String(x.id) === String(questionId));
  const opt = q?.options.find((o) => (o.tags ?? []).includes(tag));
  return opt?.text ?? null;
}

function pct(n: number, d: number): string {
  if (!d) return '—';
  return `${Math.round((n / d) * 100)}%`;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function sumDays(rows: NeedsDay[], key: keyof NeedsDay): number {
  return rows.reduce((a, r) => a + (typeof r[key] === 'number' ? (r[key] as number) : 0), 0);
}

function Panel({
  title,
  hint,
  href,
  children,
}: {
  title: string;
  hint?: string;
  href: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-gray-800">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-gray-400">{hint}</p>}
        </div>
        <Link href={href} className="shrink-0 text-xs font-medium text-green-700 hover:underline">
          자세히
        </Link>
      </div>
      {children}
    </section>
  );
}

function Pending() {
  return <p className="py-8 text-center text-sm text-gray-400">불러오는 중…</p>;
}

function Failed({ message }: { message: string }) {
  return (
    <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
      불러오지 못했습니다. {message}
    </p>
  );
}

function Chip({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="min-w-[128px] rounded-xl border border-gray-100 bg-gray-50 px-3 py-2.5">
      <div className="text-[11px] text-gray-400">{label}</div>
      <div className="text-lg font-bold tabular-nums text-gray-900">{value}</div>
      {sub && <div className="text-[11px] leading-snug text-gray-400">{sub}</div>}
    </div>
  );
}

function Bars({
  rows,
  total,
}: {
  rows: { label: string; count: number; color?: string }[];
  total?: number;
}) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  const denom = total ?? rows.reduce((a, r) => a + r.count, 0);
  if (rows.length === 0) {
    return <p className="text-sm text-gray-400">아직 기록이 없습니다.</p>;
  }
  return (
    <div className="space-y-2">
      {rows.map((r) => {
        const width = Math.round((r.count / max) * 100);
        return (
          <div key={r.label} className="flex items-center gap-3 text-sm">
            <span className="w-36 shrink-0 truncate text-gray-700" title={r.label}>
              {r.label}
            </span>
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-gray-100">
              <div
                className="h-full rounded-full"
                style={{ width: `${width}%`, backgroundColor: r.color ?? '#34d399' }}
              />
            </div>
            <span className="w-24 shrink-0 text-right tabular-nums text-gray-600">
              {r.count.toLocaleString()}
              <span className="text-gray-400"> · {pct(r.count, denom)}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function labeled<T extends { key: string; count: number }>(
  rows: T[],
  labels: Record<string, string>,
  n = 4,
) {
  return rows.slice(0, n).map((r) => ({
    label: labels[r.key] ?? r.key,
    count: r.count,
  }));
}

export default function AnalyticsPage() {
  const [tick, setTick] = useState(0);
  const [patterns, setPatterns] = useState<Load<ActivityPatterns>>({ status: 'loading' });
  const [activation, setActivation] = useState<Load<ActivationFunnel>>({ status: 'loading' });
  const [onboarding, setOnboarding] = useState<Load<OnboardingFunnel>>({ status: 'loading' });
  const [needs, setNeeds] = useState<Load<NeedsStats>>({ status: 'loading' });
  const [gyeol, setGyeol] = useState<Load<GyeolStats>>({ status: 'loading' });
  const [gyeolq, setGyeolq] = useState<Load<DataCollectionStats>>({ status: 'loading' });
  const [matching, setMatching] = useState<Load<MatchingStats>>({ status: 'loading' });
  const [outings, setOutings] = useState<Load<OutingFunnelRow[]>>({ status: 'loading' });
  const [engagement, setEngagement] = useState<Load<EngagementPayload>>({ status: 'loading' });
  const [churn, setChurn] = useState<Load<ChurnSummary>>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    const load = <T,>(
      set: (v: Load<T>) => void,
      run: () => Promise<T>,
    ) => {
      run()
        .then((data) => {
          if (!cancelled) set({ status: 'ready', data });
        })
        .catch((e) => {
          if (!cancelled) set({ status: 'error', message: errMsg(e) });
        });
    };

    load(setPatterns, () => getActivityPatterns(30));
    load(setActivation, () => getActivationFunnel(30));
    load(setOnboarding, () => getOnboardingFunnel());
    load(setNeeds, () => getNeedsStats());
    load(setGyeol, () => getGyeolStats());
    load(setGyeolq, () => getDataCollectionStats());
    load(setMatching, () => getMatchingStats());
    load(setOutings, () => getOutingFunnel(14));

    fetch('/api/backend/engagement', { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        return body as EngagementPayload;
      })
      .then((data) => {
        if (!cancelled) setEngagement({ status: 'ready', data });
      })
      .catch((e) => {
        if (!cancelled) setEngagement({ status: 'error', message: errMsg(e) });
      });

    getDocs(query(collection(db, 'churn_surveys'), orderBy('createdAt', 'desc'), limit(300)))
      .then((snap) => {
        const rows = snap.docs.map((d) => {
          const data = d.data();
          const days = data.daysSinceSignup;
          return {
            code: (data.reason as string) || 'other',
            label: (data.reasonLabel as string) || '기타',
            days: typeof days === 'number' ? days : null,
          };
        });
        const reasonMap = new Map<string, { label: string; count: number }>();
        for (const r of rows) {
          const cur = reasonMap.get(r.code) ?? { label: r.label, count: 0 };
          cur.count += 1;
          reasonMap.set(r.code, cur);
        }
        const reasons = [...reasonMap.entries()]
          .map(([code, v]) => ({ code, label: v.label, count: v.count }))
          .sort((a, b) => b.count - a.count);
        const withDays = rows.filter((r) => r.days != null);
        const bucketOf = (test: (d: number) => boolean) => {
          const hit = withDays.filter((r) => test(r.days as number));
          const top = [...hit.reduce((m, r) => m.set(r.label, (m.get(r.label) ?? 0) + 1), new Map<string, number>())]
            .sort((a, b) => b[1] - a[1])[0];
          return { count: hit.length, top: top ? top[0] : null };
        };
        const d0 = bucketOf((d) => d === 0);
        const d1 = bucketOf((d) => d >= 1 && d <= 6);
        const d7 = bucketOf((d) => d >= 7);
        if (cancelled) return;
        setChurn({
          status: 'ready',
          data: {
            total: rows.length,
            reasons,
            buckets: [
              { label: '당일', count: d0.count, top: d0.top },
              { label: '첫 주', count: d1.count, top: d1.top },
              { label: '7일 이후', count: d7.count, top: d7.top },
            ],
          },
        });
      })
      .catch((e) => {
        if (!cancelled) setChurn({ status: 'error', message: errMsg(e) });
      });

    return () => {
      cancelled = true;
    };
  }, [tick]);

  const outingView = useMemo((): OutingView | null => {
    if (outings.status !== 'ready') return null;
    const rows = outings.data;
    const who = (phase: string) => new Set(rows.filter((r) => r.phase === phase).map((r) => r.uid)).size;
    const closes = rows.filter((r) => r.phase === 'sheetClose');
    const acted = closes.filter((r) => r.acted === 1).length;
    const chips = new Map<string, number>();
    for (const r of rows) {
      if (r.phase !== 'filter' || !r.chip) continue;
      chips.set(r.chip, (chips.get(r.chip) ?? 0) + 1);
    }
    return {
      open: who('tabOpen'),
      tap: who('cardTap'),
      want: who('wantToGo'),
      closes: closes.length,
      acted,
      chips: [...chips.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([label, count]) => ({ label, count })),
    };
  }, [outings]);

  const fixes = useMemo(() => buildFixes({
    patterns: patterns.status === 'ready' ? patterns.data : null,
    activation: activation.status === 'ready' ? activation.data : null,
    onboarding: onboarding.status === 'ready' ? onboarding.data : null,
    needs: needs.status === 'ready' ? needs.data : null,
    gyeol: gyeol.status === 'ready' ? gyeol.data : null,
    collection: gyeolq.status === 'ready' ? gyeolq.data : null,
    matching: matching.status === 'ready' ? matching.data : null,
    outing: outingView,
    engagement: engagement.status === 'ready' ? engagement.data : null,
    churn: churn.status === 'ready' ? churn.data : null,
  }), [patterns, activation, onboarding, needs, gyeol, gyeolq, matching, outingView, engagement, churn]);

  const warnings: StatWarning[] = [];
  if (patterns.status === 'ready' && patterns.data.error) {
    warnings.push({ label: '활동 패턴', message: patterns.data.error });
  }
  if (activation.status === 'ready') warnings.push(...activation.data.warnings);
  if (gyeolq.status === 'ready') warnings.push(...gyeolq.data.warnings);

  return (
    <div className="space-y-8">
      <Header
        title="사용 분석"
        subtitle="사용이 어디서 끊기는지, 그리고 그 지점을 어떻게 고치면 되는지. 숫자는 각 상세 화면과 같은 집계입니다."
        action={
          <button
            type="button"
            onClick={() => {
              setPatterns({ status: 'loading' });
              setActivation({ status: 'loading' });
              setOnboarding({ status: 'loading' });
              setNeeds({ status: 'loading' });
              setGyeol({ status: 'loading' });
              setGyeolq({ status: 'loading' });
              setMatching({ status: 'loading' });
              setOutings({ status: 'loading' });
              setEngagement({ status: 'loading' });
              setChurn({ status: 'loading' });
              setTick((n) => n + 1);
            }}
            className="rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            다시 불러오기
          </button>
        }
      />

      {warnings.length > 0 && <StatWarnings warnings={warnings} />}

      <FixBoard
        fixes={fixes}
        pending={[patterns, activation, onboarding, needs, gyeol, gyeolq, matching, outings, engagement, churn]
          .some((s) => s.status === 'loading')}
      />

      <Panel
        title="앱 안에서 하는 일"
        hint="최근 30일 activity_daily. 하루에 몇 번을 열든 그 날은 1일입니다."
        href="/dashboard/patterns"
      >
        {patterns.status === 'loading' && <Pending />}
        {patterns.status === 'error' && <Failed message={patterns.message} />}
        {patterns.status === 'ready' && !patterns.data.error && (
          <PatternBody data={patterns.data} />
        )}
        {patterns.status === 'ready' && patterns.data.error && (
          <p className="text-sm text-gray-500">이 구간의 0은 집계 실패입니다. 위 경고를 보세요.</p>
        )}
      </Panel>

      <Panel
        title="눈팅인가, 나오는가"
        hint="밖으로 닿는 행동(메시지·신청·인사·글)이 있으면 적극. 결큐와 자리 구경은 혼자 하는 일이라 눈팅입니다."
        href="/dashboard/engagement"
      >
        {engagement.status === 'loading' && <Pending />}
        {engagement.status === 'error' && <Failed message={engagement.message} />}
        {engagement.status === 'ready' && <EngagementBody data={engagement.data} />}
      </Panel>

      <Panel
        title="가입한 뒤 첫 사용"
        hint="온보딩을 마친 다음이 사용의 시작입니다. 결큐 1개, 3개(사람이 보임), 다른 날 재방문."
        href="/dashboard/onboarding"
      >
        <div className="space-y-5">
          {onboarding.status === 'loading' && <Pending />}
          {onboarding.status === 'error' && <Failed message={onboarding.message} />}
          {onboarding.status === 'ready' && (
            <div>
              <p className="mb-2 text-xs font-semibold text-gray-500">
                전체 계정 {onboarding.data.totalSignedUp.toLocaleString()}명 — 지금 멈춰 있는 단계
              </p>
              <Bars
                total={onboarding.data.totalSignedUp}
                rows={[
                  { label: '가입만', count: onboarding.data.bySignedUp, color: '#fca5a5' },
                  { label: '인증만', count: onboarding.data.byNiceDone, color: '#fdba74' },
                  { label: '프로필 도중', count: onboarding.data.byProfilePartial, color: '#fde68a' },
                  { label: '온보딩 완료', count: onboarding.data.byCompleted, color: '#34d399' },
                ]}
              />
            </div>
          )}
          {activation.status === 'loading' && <Pending />}
          {activation.status === 'error' && <Failed message={activation.message} />}
          {activation.status === 'ready' && (
            <div>
              <p className="mb-2 text-xs font-semibold text-gray-500">
                최근 {activation.data.windowDays}일 가입 {activation.data.signups}명
              </p>
              <div className="flex gap-3 overflow-x-auto pb-1">
                <Chip label="결큐 첫 답" value={pct(activation.data.answered1, activation.data.signups)} sub={`${activation.data.answered1}명`} />
                <Chip label="3답 게이트" value={pct(activation.data.gateCleared, activation.data.signups)} sub={`${activation.data.gateCleared}명`} />
                <Chip
                  label="다른 날 재방문"
                  value={pct(activation.data.returned, activation.data.returnedEligible)}
                  sub={`기회 있던 ${activation.data.returnedEligible}명 중 ${activation.data.returned}명`}
                />
              </div>
            </div>
          )}
        </div>
      </Panel>

      <Panel
        title="설문이 말하는 수요"
        hint="광고 랜딩(/needs, /enjoy)과 무가입 결 유형 테스트. 앱 안 회원과 다른 사람들입니다."
        href="/dashboard/needs"
      >
        <div className="space-y-6">
          {needs.status === 'loading' && <Pending />}
          {needs.status === 'error' && <Failed message={needs.message} />}
          {needs.status === 'ready' && <NeedsBody needs={needs.data} />}
          {gyeol.status === 'loading' && <Pending />}
          {gyeol.status === 'error' && <Failed message={gyeol.message} />}
          {gyeol.status === 'ready' && <GyeolTestBody gyeol={gyeol.data} />}
        </div>
      </Panel>

      <Panel
        title="결큐를 얼마나 푸나"
        hint="프로필을 마친 사람 기준의 참여. 3답이면 사람 리스트, 7답이면 결모임 조립 풀."
        href="/dashboard/data-collection"
      >
        {gyeolq.status === 'loading' && <Pending />}
        {gyeolq.status === 'error' && <Failed message={gyeolq.message} />}
        {gyeolq.status === 'ready' && <GyeolqBody data={gyeolq.data} />}
      </Panel>

      <Panel
        title="사람에게 닿는가"
        hint="웨이브는 누적 전체. 갈 곳은 최근 14일, 사람 수(같은 사람이 여러 번 열어도 1명)."
        href="/dashboard/matching"
      >
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            {matching.status === 'loading' && <Pending />}
            {matching.status === 'error' && <Failed message={matching.message} />}
            {matching.status === 'ready' && <WaveBody matching={matching.data} />}
          </div>
          <div>
            {outings.status === 'loading' && <Pending />}
            {outings.status === 'error' && <Failed message={outings.message} />}
            {outingView && <OutingBody outing={outingView} />}
          </div>
        </div>
      </Panel>

      <Panel
        title="떠나는 이유"
        hint="계정을 지울 때 고른 이유. 건너뛸 수 있고, 지우지 않고 안 들어오는 사람은 여기 없습니다. 최근 300건."
        href="/dashboard/churn-surveys"
      >
        {churn.status === 'loading' && <Pending />}
        {churn.status === 'error' && <Failed message={churn.message} />}
        {churn.status === 'ready' && <ChurnBody data={churn.data} />}
      </Panel>
    </div>
  );
}

function PatternBody({ data }: { data: ActivityPatterns }) {
  const b = data.engagementBuckets;
  const engTotal = b.visitOnly + b.waveSender + b.conversationOpener + b.messageSender;
  const peakHour = data.peakHours.reduce((a, x) => (x.count > a.count ? x : a), data.peakHours[0]);
  const peakDow = data.dayOfWeek.indexOf(Math.max(...data.dayOfWeek));
  return (
    <div className="space-y-5">
      <div className="flex gap-3 overflow-x-auto pb-1">
        <Chip label="활동 회원" value={data.totalActiveUsers.toLocaleString()} sub="30일 중 하루라도 연 사람" />
        <Chip label="활동일 중앙값" value={`${data.medianActiveDays}일`} sub={`평균 ${data.avgActiveDays}일`} />
        <Chip
          label="주간 재방문"
          value={pct(data.weekReturn.returned, data.weekReturn.eligible)}
          sub={`${data.weekReturn.returned}/${data.weekReturn.eligible}명`}
        />
        <Chip label="하루 체류 신호" value={data.avgHeartbeatsPerUser} sub="하트비트/인 · 30분 단위" />
        <Chip
          label="가장 붐비는 때"
          value={peakHour && peakHour.count > 0 ? `${peakHour.hour}시` : '—'}
          sub={peakDow >= 0 && data.dayOfWeek[peakDow] > 0 ? `${DOW[peakDow]}요일` : undefined}
        />
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-500">며칠 들어왔나</p>
          <Bars
            total={data.totalActiveUsers}
            rows={data.activeDaysBuckets.map((x, i) => ({
              label: x.label,
              count: x.count,
              color: ['#d1d5db', '#a7f3d0', '#6ee7b7', '#34d399', '#059669'][i],
            }))}
          />
        </div>
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-500">가장 깊은 행동, 한 명당 하나</p>
          <Bars
            total={engTotal}
            rows={[
              { label: '구경만', count: b.visitOnly, color: '#d1d5db' },
              { label: '웨이브', count: b.waveSender, color: '#a7f3d0' },
              { label: '대화 열기', count: b.conversationOpener, color: '#6ee7b7' },
              { label: '메시지', count: b.messageSender, color: '#059669' },
            ]}
          />
        </div>
      </div>
    </div>
  );
}

function EngagementBody({ data }: { data: EngagementPayload }) {
  const seen = new Set<string>();
  const traits = (data.traits.engaged ?? [])
    .filter((t) => t.lift > 1.08)
    .filter((t) => {
      const text = answerText(t.questionId, t.tag) ?? t.tag;
      if (seen.has(text)) return false;
      seen.add(text);
      return true;
    })
    .slice(0, 3);
  return (
    <div className="space-y-4">
      <p className="text-xs text-gray-400">
        회원 {data.total}명 · {data.dormantDays}일 넘게 안 들어오면 휴면
      </p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {data.segments.map((s) => (
          <div key={s.key} className="rounded-xl border border-gray-100 bg-gray-50 p-3">
            <p className="text-xs font-semibold text-gray-500">{s.label}</p>
            <p className="text-2xl font-bold tabular-nums text-gray-900">{s.count}명</p>
            <p className="mt-1 text-[11px] tabular-nums text-gray-500">
              결큐 {s.avgGyeolq} · 자리 {s.avgSeatViews}번 · 말 {s.avgMsgs}
            </p>
          </div>
        ))}
      </div>
      {traits.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold text-gray-500">
            나오는 분에게 더 많은 결큐 답
          </p>
          <p className="mb-2 text-[11px] text-gray-400">
            같은 질문에 답한 사람끼리만 비교한 배율입니다. 표본이 얇으면 방향만 보세요.
          </p>
          <ul className="space-y-1 text-sm text-gray-800">
            {traits.map((t) => (
              <li key={`${t.questionId}-${t.tag}`}>
                <span className="mr-2 tabular-nums text-green-700">{t.lift.toFixed(1)}배</span>
                “{answerText(t.questionId, t.tag) ?? t.tag}”
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function NeedsBody({ needs }: { needs: NeedsStats }) {
  const last7 = needs.daily.slice(-7);
  const prev7 = needs.daily.length >= 14 ? needs.daily.slice(-14, -7) : [];
  const start = sumDays(last7, 'start');
  const prevStart = sumDays(prev7, 'start');
  const down = sumDays(last7, 'download') + sumDays(last7, 'skipDownload');
  const prevDown = sumDays(prev7, 'download') + sumDays(prev7, 'skipDownload');
  const complete = sumDays(last7, 'complete');
  const yes = needs.enjoy.child.hasChild.find((x) => x.key === 'yes')?.count ?? 0;
  const no = needs.enjoy.child.hasChild.find((x) => x.key === 'no')?.count ?? 0;

  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2 text-xs font-semibold text-gray-500">니즈 설문 · 최근 7일</p>
        <div className="flex gap-3 overflow-x-auto pb-1">
          <Chip label="도착" value={start} sub={deltaText(start, prevStart)} />
          <Chip label="완주" value={complete} sub={pct(complete, start)} />
          <Chip label="앱 받기" value={down} sub={deltaText(down, prevDown) ?? '완주 + 건너뛰기'} />
        </div>
        {needs.byVariant.length > 0 && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] text-gray-400">
                  <th className="py-1 pr-3 font-medium">랜딩</th>
                  <th className="py-1 px-2 text-right font-medium">도착</th>
                  <th className="py-1 px-2 text-right font-medium">첫 질문에서 나감</th>
                  <th className="py-1 px-2 text-right font-medium">완주</th>
                  <th className="py-1 pl-2 text-right font-medium">다운</th>
                </tr>
              </thead>
              <tbody>
                {needs.byVariant.map((v) => (
                  <tr key={v.variant} className="border-t border-gray-50">
                    <td className="py-1.5 pr-3 text-gray-800">{v.label}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{v.arrivals}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-gray-500">
                      {v.q1Abandoned} ({pct(v.q1Abandoned, v.arrivals)})
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{v.completed}</td>
                    <td className="py-1.5 pl-2 text-right tabular-nums">{v.downloaded}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Mini title="삶의 변화 · 완주자 누적" rows={labeled(needs.situation, NEEDS_LABELS)} />
        <Mini title="하고 싶은 것 · 완주자 누적" rows={labeled(needs.activity, NEEDS_LABELS)} />
        <Mini title="걱정 · 완주자 누적" rows={labeled(needs.worry, NEEDS_LABELS)} />
        <Mini title="온라인 먼저 vs 만나서" rows={labeled(needs.funnel, NEEDS_LABELS)} />
      </div>

      {needs.enjoy.respondents > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-500">
            /enjoy 밝은판 · 답한 사람 {needs.enjoy.respondents}명, 다운 {needs.enjoy.downloaded}명.
            보기가 달라 /needs와 합치지 않습니다.
          </p>
          <div className="grid gap-6 md:grid-cols-3">
            <Mini title="하고 싶은 것" rows={labeled(needs.enjoy.activity, ENJOY_LABELS)} />
            <Mini title="지역" rows={labeled(needs.enjoy.district, ENJOY_LABELS)} />
            <Mini title="바깥 활동" rows={labeled(needs.enjoy.outing, ENJOY_LABELS)} />
          </div>
          {needs.enjoy.child.answered > 0 && (
            <p className="mt-3 text-xs text-gray-500">
              자녀 질문에 답한 세션 {needs.enjoy.child.answered} · 있어요 {yes} · 없어요 {no}
            </p>
          )}
        </div>
      )}

    </div>
  );
}

function GyeolTestBody({ gyeol }: { gyeol: GyeolStats }) {
  const sf = gyeol.sessionFunnel;
  const under = gyeol.ageBandDistribution.find((d) => d.band === 'under45')?.count ?? 0;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs font-semibold text-gray-500">결 유형 테스트 · 세션 기준</p>
        <Link href="/dashboard/gyeol" className="text-xs font-medium text-green-700 hover:underline">
          결 유형 자세히
        </Link>
      </div>
      <div className="mb-3 flex gap-3 overflow-x-auto pb-1">
        <Chip label="시작" value={sf.total} />
        <Chip label="완료" value={pct(sf.completed, sf.total)} sub={`${sf.completed}세션`} />
        <Chip label="다운 클릭" value={pct(sf.downloaded, sf.completed)} sub={`${sf.downloaded}세션 · 완료 중`} />
        {gyeol.ageAnswered > 0 && (
          <Chip
            label="45세 미만"
            value={pct(under, gyeol.ageAnswered)}
            sub={`나이 응답 ${gyeol.ageAnswered}명 중 ${under}명`}
          />
        )}
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <Mini
          title="완료한 유형"
          rows={gyeol.typeDistribution.slice(0, 5).map((t) => ({
            label: gyeolTypeLabel(t.type),
            count: t.count,
          }))}
        />
        <Mini
          title="누구와 있고 싶은지"
          rows={gyeol.comfortDistribution.map((c) => ({
            label: GYEOL_COMFORT_LABELS[c.comfort] ?? c.comfort,
            count: c.count,
          }))}
        />
      </div>
    </div>
  );
}

function deltaText(now: number, prev: number): string | undefined {
  if (prev <= 0) return undefined;
  const d = Math.round(((now - prev) / prev) * 100);
  if (d === 0) return '직전 7일과 같음';
  return `직전 7일 ${d > 0 ? '▲' : '▼'}${Math.abs(d)}%`;
}

function Mini({ title, rows }: { title: string; rows: { label: string; count: number }[] }) {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold text-gray-500">{title}</p>
      <Bars rows={rows} />
    </div>
  );
}

function GyeolqBody({ data }: { data: DataCollectionStats }) {
  const answered = data.totalUsers - (data.depthBuckets.find((b) => b.label.startsWith('0'))?.count ?? 0);
  return (
    <div className="space-y-5">
      <div className="flex gap-3 overflow-x-auto pb-1">
        <Chip
          label="결큐 참여"
          value={pct(data.usersWithTags, data.usersCompletedProfile)}
          sub={`프로필 완료 ${data.usersCompletedProfile}명 중 ${data.usersWithTags}명`}
        />
        <Chip label="3답 게이트" value={data.gateEligible} sub={`답 시작 ${answered}명 중`} />
        <Chip label="7답 결모임" value={data.moimEligible} sub="자동 조립 풀" />
        <Chip label="오늘 답변" value={data.todaysDailyAnswers} sub={`8개까지 푼 사람 ${data.usersAtDailyCap}명`} />
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-500">답변 깊이 · 전체 사용자 문서</p>
          <Bars
            total={data.totalUsers}
            rows={data.depthBuckets.map((b) => ({ label: b.label, count: b.count }))}
          />
        </div>
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-500">
            어디서 알게 됐나요 · 고른 사람 {data.acquisitionAnswered}명
          </p>
          <Bars
            total={data.acquisitionAnswered}
            rows={data.acquisitionChannels.slice(0, 6).map((c) => ({
              label: ACQ_LABELS[c.channel] ?? c.channel,
              count: c.count,
            }))}
          />
        </div>
      </div>
    </div>
  );
}

function WaveBody({ matching }: { matching: MatchingStats }) {
  const responded = matching.acceptedWaves + matching.declinedWaves;
  return (
    <div>
      <p className="mb-2 text-xs font-semibold text-gray-500">
        웨이브 · 최근 7일 {matching.wavesLast7d}건, 대화 {matching.conversationsLast7d}개
      </p>
      <div className="mb-3 flex gap-3 overflow-x-auto pb-1">
        <Chip label="응답률" value={`${matching.responseRate}%`} sub={`${responded}/${matching.totalWaves}`} />
        <Chip label="수락률" value={`${matching.acceptanceRate}%`} sub="응답한 것 가운데" />
        <Chip label="수락 → 대화" value={`${matching.conversationStartRate}%`} />
      </div>
      <Bars
        total={matching.totalWaves}
        rows={[
          { label: '대기', count: matching.pendingWaves, color: '#d1d5db' },
          { label: '수락', count: matching.acceptedWaves, color: '#34d399' },
          { label: '거절', count: matching.declinedWaves, color: '#fca5a5' },
        ]}
      />
    </div>
  );
}

function OutingBody({ outing }: { outing: OutingView }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-xs font-semibold text-gray-500">갈 곳 · 최근 14일</p>
        <Link href="/dashboard/outings" className="text-xs font-medium text-green-700 hover:underline">
          갈 곳 자세히
        </Link>
      </div>
      <div className="mb-3 flex gap-3 overflow-x-auto pb-1">
        <Chip label="탭을 연 사람" value={outing.open} />
        <Chip label="카드를 누른 사람" value={outing.tap} />
        <Chip label="같이 갈래요" value={outing.want} sub={pct(outing.want, outing.open)} />
        <Chip
          label="시트에서 뭔가 함"
          value={pct(outing.acted, outing.closes)}
          sub={`${outing.acted}/${outing.closes}번`}
        />
      </div>
      <p className="mb-2 text-xs font-semibold text-gray-500">눌러 본 관심 칩</p>
      <Bars rows={outing.chips} />
    </div>
  );
}

function ChurnBody({ data }: { data: ChurnSummary }) {
  if (data.total === 0) {
    return <p className="text-sm text-gray-400">아직 기록된 탈퇴 사유가 없습니다.</p>;
  }
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div>
        <p className="mb-2 text-xs font-semibold text-gray-500">사유 · {data.total}건</p>
        <Bars rows={data.reasons.slice(0, 6)} />
      </div>
      <div>
        <p className="mb-2 text-xs font-semibold text-gray-500">가입 며칠 만에</p>
        <div className="space-y-2">
          {data.buckets.map((b) => (
            <div key={b.label} className="flex items-baseline justify-between rounded-xl bg-gray-50 px-3 py-2 text-sm">
              <span className="text-gray-700">{b.label}</span>
              <span className="tabular-nums text-gray-900">
                {b.count}건
                {b.top && <span className="ml-2 text-xs text-gray-400">{b.top}</span>}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// 고칠 곳 — 이미 받아 온 집계에서 '어디가 끊기고, 무엇을 바꾸면 되는지'만 고른다.
// 추가 읽기는 없다. 비율 기준은 각 상세 화면이 이미 쓰던 것과 맞춘다.
// 표본이 얇으면 카드를 만들지 않는다. 적은 수로 단정하면 엉뚱한 수정이 나간다.
type Severity = 'action' | 'watch' | 'good';

type Fix = {
  id: string;
  severity: Severity;
  title: string;
  metric: string;
  reading: string;
  action: string;
  href: string;
  hrefLabel: string;
};

const SEV_ORDER: Record<Severity, number> = { action: 0, watch: 1, good: 2 };

const SEV_STYLE: Record<Severity, { card: string; chip: string; label: string }> = {
  action: { card: 'border-rose-200 bg-rose-50/70', chip: 'bg-rose-100 text-rose-700', label: '지금 고치기' },
  watch: { card: 'border-amber-200 bg-amber-50/70', chip: 'bg-amber-100 text-amber-800', label: '지켜보기' },
  good: { card: 'border-emerald-200 bg-emerald-50/70', chip: 'bg-emerald-100 text-emerald-800', label: '참고' },
};

const CHURN_FIX: Record<string, Pick<Fix, 'href' | 'hrefLabel' | 'action'>> = {
  no_match: {
    href: '/dashboard/matching',
    hrefLabel: '매칭에서 보기',
    action: '사람 리스트가 비거나 결이 안 맞습니다. 결큐 3개를 넘긴 사람이 추천에 보이는지, 보낸 웨이브가 수락되는지부터 확인합니다.',
  },
  empty_app: {
    href: '/dashboard/outings',
    hrefLabel: '갈 곳에서 보기',
    action: '열자마자 비어 있습니다. 갈 곳에서 많이 누른 관심으로 이번 주 자리를 하나 엽니다.',
  },
  too_long: {
    href: '/dashboard/onboarding',
    hrefLabel: '온보딩에서 보기',
    action: '가입부터 첫 화면까지가 깁니다. 본인인증 전에 멈춘 사람, 결큐 한 개 전에 나간 사람, 그 두 단계만 줄입니다.',
  },
  hard_to_use: {
    href: '/dashboard/onboarding',
    hrefLabel: '온보딩에서 보기',
    action: '누르는 법이 어렵습니다. 가장 많이 멈춘 단계의 버튼 하나와 그 다음 화면만 줄입니다.',
  },
  not_using: {
    href: '/dashboard/patterns',
    hrefLabel: '패턴에서 보기',
    action: '들어왔다가 끊깁니다. 리마인드는 가장 붐비는 시각 한 번만 보내고, 빈 날을 매일 알림으로 채우지 않습니다.',
  },
  bad_experience: {
    href: '/dashboard/safety',
    hrefLabel: '안전 센터에서 보기',
    action: '만남이나 대화가 불편했습니다. 처리 안 된 신고와 그 주의 자리를 먼저 봅니다.',
  },
  privacy_concern: {
    href: '/dashboard/identity',
    hrefLabel: '본인확인에서 보기',
    action: '개인정보가 불안합니다. 인증 화면 위에, 이 확인이 어디에 쓰이는지 한 문장을 넣습니다.',
  },
  other: {
    href: '/dashboard/churn-surveys',
    hrefLabel: '적은 문장 보기',
    action: '보기에 없는 이유입니다. 직접 쓴 문장에서 두 번 이상 반복된 것만 고칩니다.',
  },
};

function rate(n: number, d: number): number | null {
  if (d <= 0) return null;
  return n / d;
}

function buildFixes(src: {
  patterns: ActivityPatterns | null;
  activation: ActivationFunnel | null;
  onboarding: OnboardingFunnel | null;
  needs: NeedsStats | null;
  gyeol: GyeolStats | null;
  collection: DataCollectionStats | null;
  matching: MatchingStats | null;
  outing: OutingView | null;
  engagement: EngagementPayload | null;
  churn: ChurnSummary | null;
}): Fix[] {
  const out: Fix[] = [];

  const p = src.patterns;
  if (p && !p.error && p.totalActiveUsers >= 8) {
    const once = p.activeDaysBuckets.find((b) => b.label === '1일')?.count ?? 0;
    const onceRate = rate(once, p.totalActiveUsers);
    if (onceRate != null && onceRate >= 0.3) {
      out.push({
        id: 'once',
        severity: onceRate >= 0.45 ? 'action' : 'watch',
        title: '한 번 보고 안 돌아옴',
        metric: pct(once, p.totalActiveUsers),
        reading: `최근 30일에 앱을 연 ${p.totalActiveUsers}명 중 ${once}명은 그 날이 하루뿐입니다. 첫 화면에서 할 일이 안 보인 사람입니다.`,
        action: '가입 직후 첫 화면에 결큐 1개, 또는 오늘 열리는 자리 1개만 남깁니다. 그 외 탭은 그 다음으로 미룹니다.',
        href: '/dashboard/onboarding',
        hrefLabel: '가입 직후에서 보기',
      });
    }

    const buckets = p.engagementBuckets;
    const eng = buckets.visitOnly + buckets.waveSender + buckets.conversationOpener + buckets.messageSender;
    const browse = rate(buckets.visitOnly, eng);
    if (browse != null && eng >= 8 && browse >= 0.4) {
      out.push({
        id: 'browse-only',
        severity: browse >= 0.55 ? 'action' : 'watch',
        title: '들어와 구경만 함',
        metric: pct(buckets.visitOnly, eng),
        reading: `활동을 한 ${eng}명 중 ${buckets.visitOnly}명의 가장 깊은 행동은 앱을 연 것입니다. 웨이브도 메시지도 없습니다.`,
        action: '홈에서 사람 카드나 자리 카드로 바로 들어가게 합니다. 목록을 한 번 더 거치는 화면을 뺍니다.',
        href: '/dashboard/patterns',
        hrefLabel: '패턴에서 보기',
      });
    }

    if (p.weekReturn.eligible >= 8) {
      const back = rate(p.weekReturn.returned, p.weekReturn.eligible);
      if (back != null && back < 0.4) {
        out.push({
          id: 'week-return',
          severity: back < 0.25 ? 'action' : 'watch',
          title: '지난주에 온 사람이 이번 주에 없음',
          metric: pct(p.weekReturn.returned, p.weekReturn.eligible),
          reading: `지지난주 온 ${p.weekReturn.eligible}명 중 ${p.weekReturn.returned}명만 지난주에도 왔습니다. 한 번 습관이 되다가 끊긴 구간입니다.`,
          action: '가장 붐비는 요일·시각에 자리 하나 공지만 보냅니다. 접속이 없는 날마다 알림을 보내지 않습니다.',
          href: '/dashboard/patterns',
          hrefLabel: '언제 오는지 보기',
        });
      }
    }

    const peak = p.peakHours.reduce((a, x) => (x.count > a.count ? x : a), p.peakHours[0]);
    const dow = p.dayOfWeek.indexOf(Math.max(...p.dayOfWeek));
    if (peak && peak.count > 0 && dow >= 0 && p.dayOfWeek[dow] > 0) {
      out.push({
        id: 'when',
        severity: 'good',
        title: '사람이 있는 시각',
        metric: `${DOW[dow]} ${peak.hour}시`,
        reading: `최근 30일 중 앱이 가장 붐비는 때는 ${DOW[dow]}요일 ${peak.hour}시입니다. 그 밖에 보낸 공지는 닫힌 화면에 쌓입니다.`,
        action: `푸시, 자리 공지, 리마인드를 ${DOW[dow]}요일 ${peak.hour}시 전후로 모읍니다.`,
        href: '/dashboard/patterns',
        hrefLabel: '시간대 보기',
      });
    }
  }

  const engData = src.engagement;
  if (engData) {
    const lurker = engData.segments.find((s) => s.key === 'lurker');
    const engaged = engData.segments.find((s) => s.key === 'engaged');
    const tried = engData.segments.find((s) => s.key === 'tried');
    const moving = (lurker?.count ?? 0) + (engaged?.count ?? 0) + (tried?.count ?? 0);
    if (lurker && lurker.count >= 5 && moving > 0) {
      const share = lurker.count / moving;
      const lookedHard = lurker.avgSeatViews >= 8 || lurker.avgGyeolq >= 15;
      if (share >= 0.35) {
        const trait = (engData.traits.lurker ?? []).find((t) => t.lift > 1.15);
        const traitLine = trait
          ? ` 눈팅 쪽에 더 많은 답은 “${answerText(trait.questionId, trait.tag) ?? trait.tag}”입니다.`
          : '';
        out.push({
          id: 'lurker-step',
          severity: lookedHard ? 'action' : 'watch',
          title: lookedHard ? '관심은 있는데 마지막 버튼을 안 누름' : '눈팅이 적극보다 많음',
          metric: `${lurker.count}명`,
          reading: `${lurker.label} ${lurker.count}명은 결큐를 평균 ${lurker.avgGyeolq}개 풀고 자리를 ${lurker.avgSeatViews}번 열었습니다. 메시지 평균은 ${lurker.avgMsgs}개입니다.${traitLine}`,
          action: lookedHard
            ? '자리 카드에서 신청 버튼을 맨 위로 올립니다. 자리 열람이 많은 분부터 이번 주 자리에 직접 권합니다.'
            : '홈 첫 칸을 오늘의 자리 하나로 바꿉니다. 둘러보기 목록은 그 아래로 내립니다.',
          href: '/dashboard/engagement',
          hrefLabel: '눈팅 명단 보기',
        });
      }
    }
  }

  const o = src.onboarding;
  if (o && o.totalSignedUp >= 10) {
    const stuck = rate(o.bySignedUp, o.totalSignedUp);
    if (stuck != null && stuck >= 0.2) {
      out.push({
        id: 'nice',
        severity: stuck >= 0.35 ? 'action' : 'watch',
        title: '본인인증 전에 멈춤',
        metric: pct(o.bySignedUp, o.totalSignedUp),
        reading: `계정 ${o.totalSignedUp}명 중 ${o.bySignedUp}명은 가입만 하고 본인인증을 끝내지 못했습니다. 앱 안의 사용 패턴에는 이 사람들이 아직 없습니다.`,
        action: '인증 안내에서 막힌 사유(연령, 중복, 중간 이탈)를 보고, 그 화면의 다음 버튼만 고칩니다.',
        href: '/dashboard/onboarding',
        hrefLabel: '멈춘 단계 보기',
      });
    }
  }

  const a = src.activation;
  if (a && a.signups >= 8) {
    const first = rate(a.answered1, a.signups);
    if (first != null && first < 0.6) {
      out.push({
        id: 'first-answer',
        severity: first < 0.4 ? 'action' : 'watch',
        title: '결큐를 한 개도 안 풂',
        metric: pct(a.answered1, a.signups),
        reading: `최근 ${a.windowDays}일 가입 ${a.signups}명 중 ${a.answered1}명만 결큐를 시작했습니다. 3개를 넘겨 사람이 보이는 곳은 ${a.gateCleared}명입니다.`,
        action: '온보딩이 끝나는 화면에 결큐 1개를 붙여, 건너뛰면 홈으로 못 가게 합니다. 카피는 “3개면 사람이 보여요” 하나로 둡니다.',
        href: '/dashboard/onboarding',
        hrefLabel: '가입 후 활성화 보기',
      });
    }
    if (a.returnedEligible >= 8) {
      const back = rate(a.returned, a.returnedEligible);
      if (back != null && back < 0.35) {
        out.push({
          id: 'next-day',
          severity: back < 0.2 ? 'action' : 'watch',
          title: '가입 다음 날에 안 돌아옴',
          metric: pct(a.returned, a.returnedEligible),
          reading: `다시 올 기회가 있던 ${a.returnedEligible}명 중 ${a.returned}명만 가입일과 다른 날에 앱을 열었습니다.`,
          action: '가입 다음 날, 가장 붐비는 시각에 자리 또는 결큐 하나만 알립니다. 가입 당일에는 알림을 겹치지 않습니다.',
          href: '/dashboard/onboarding',
          hrefLabel: '재방문 보기',
        });
      }
    }
  }

  const c = src.collection;
  if (c && c.usersCompletedProfile >= 10) {
    const part = rate(c.usersWithTags, c.usersCompletedProfile);
    if (part != null && part < 0.5) {
      out.push({
        id: 'gyeolq-start',
        severity: part < 0.25 ? 'action' : 'watch',
        title: '프로필은 있는데 결큐가 없음',
        metric: pct(c.usersWithTags, c.usersCompletedProfile),
        reading: `프로필을 마친 ${c.usersCompletedProfile}명 중 ${c.usersWithTags}명만 결큐 태그가 있습니다. 태그가 없는 사람은 추천에서 빠집니다.`,
        action: '홈 상단에 오늘 결큐를 고정합니다. 이미 답을 시작한 사람에게는 3개·7개 진행만 보여 줍니다.',
        href: '/dashboard/data-collection',
        hrefLabel: '결큐 인사이트 보기',
      });
    }
    const answered = c.totalUsers - (c.depthBuckets.find((b) => b.label.startsWith('0'))?.count ?? 0);
    const gate = rate(c.gateEligible, answered);
    if (gate != null && answered >= 8 && gate < 0.6) {
      const stuck = answered - c.gateEligible;
      out.push({
        id: 'gyeolq-gate',
        severity: gate < 0.4 ? 'action' : 'watch',
        title: '1~2답에서 멈춤',
        metric: `${stuck}명`,
        reading: `결큐를 시작한 ${answered}명 중 ${c.gateEligible}명만 3답을 넘겨 사람 리스트가 열렸습니다. ${stuck}명은 보상을 보기 직전에 있습니다.`,
        action: '앞의 3개를 짧은 질문으로 바꿉니다. 2개를 푼 사람에게는 “1개만 더”만 보여 줍니다.',
        href: '/dashboard/data-collection',
        hrefLabel: '답변 깊이 보기',
      });
    }
  }

  const n = src.needs;
  if (n) {
    const landing = n.byVariant[0];
    if (landing && landing.arrivals >= 20) {
      const leave = rate(landing.q1Abandoned, landing.arrivals);
      if (leave != null && leave >= 0.45) {
        out.push({
          id: 'needs-q1',
          severity: leave >= 0.6 ? 'action' : 'watch',
          title: '설문 첫 질문에서 나감',
          metric: pct(landing.q1Abandoned, landing.arrivals),
          reading: `${landing.label} 도착 ${landing.arrivals}명 중 ${landing.q1Abandoned}명이 첫 질문에서 아무것도 누르지 않았습니다. 완주는 ${landing.completed}명입니다.`,
          action: '첫 질문 문구를 다시 갈아끼우지 않습니다. 첫 화면에 “건너뛰고 앱 받기”가 보이는지만 확인합니다.',
          href: '/dashboard/needs',
          hrefLabel: '니즈 설문 보기',
        });
      }
    }
    const topAct = n.activity[0];
    if (topAct && topAct.count >= 8) {
      const label = NEEDS_LABELS[topAct.key] ?? topAct.key;
      out.push({
        id: 'needs-activity',
        severity: 'watch',
        title: '하고 싶다고 한 것',
        metric: label,
        reading: `설문을 끝낸 사람 중 “${label}”이 ${topAct.count}명으로 가장 많습니다. 자리와 광고가 다른 말을 하면 들어온 사람이 할 일을 못 찾습니다.`,
        action: `이번 주 새 자리와 광고 문구를 “${label}”에 맞춥니다. 다른 주제를 늘리기 전에 이쪽 자리가 있는지를 봅니다.`,
        href: '/dashboard/needs',
        hrefLabel: '하고 싶은 것 보기',
      });
    }
    const topWorry = n.worry[0];
    if (topWorry && topWorry.count >= 8 && topWorry.key !== 'none') {
      const label = NEEDS_LABELS[topWorry.key] ?? topWorry.key;
      out.push({
        id: 'needs-worry',
        severity: topWorry.key === 'scam' ? 'action' : 'watch',
        title: '가장 많이 고른 걱정',
        metric: label,
        reading: `완주자가 고른 걱정 1위는 “${label}” ${topWorry.count}명입니다. 광고와 첫 화면이 이 걱정을 먼저 덜어야 다음 질문까지 갑니다.`,
        action: topWorry.key === 'scam'
          ? '광고 첫 줄과 앱 첫 화면에 본인확인·신고를 한 문장으로 넣습니다.'
          : topWorry.key === 'awkward'
            ? '첫 자리를 차 한잔이나 산책처럼 짧게 엽니다. 긴 모임 소개는 뒤로 보냅니다.'
            : topWorry.key === 'time'
              ? '자리 시간을 짧게 적고, 주중 낮 슬롯을 앞에 둡니다.'
              : `광고 첫 줄에서 “${label}”을 먼저 덜어 줍니다.`,
        href: '/dashboard/needs',
        hrefLabel: '걱정 분포 보기',
      });
    }
    const meet = n.funnel.find((f) => f.key === 'offline')?.count ?? 0;
    const chat = n.funnel.find((f) => f.key === 'online')?.count ?? 0;
    if (meet + chat >= 8 && (meet >= chat * 1.5 || chat >= meet * 1.5)) {
      const preferMeet = meet >= chat;
      out.push({
        id: 'needs-mode',
        severity: 'watch',
        title: preferMeet ? '만나고 싶어함' : '대화부터 하고 싶어함',
        metric: preferMeet ? `${meet} : ${chat}` : `${chat} : ${meet}`,
        reading: preferMeet
          ? `완주자 중 만나서 ${meet}명, 온라인 먼저 ${chat}명입니다. 앱이 대화만 권하면 들어온 이유와 어긋납니다.`
          : `완주자 중 온라인 먼저 ${chat}명, 만나서 ${meet}명입니다. 자리부터 내밀면 부담에 멈춥니다.`,
        action: preferMeet
          ? '홈 첫 추천을 대화가 아니라 이번 주 자리로 바꿉니다.'
          : '첫 추천을 메시지 한 통으로 두고, 자리는 그 다음 칸에 둡니다.',
        href: '/dashboard/needs',
        hrefLabel: '온라인/만남 보기',
      });
    }
  }

  const g = src.gyeol;
  if (g && g.ageAnswered >= 15) {
    const under = g.ageBandDistribution.find((d) => d.band === 'under45')?.count ?? 0;
    const young = rate(under, g.ageAnswered);
    if (young != null && young >= 0.25) {
      out.push({
        id: 'gyeol-age',
        severity: young >= 0.4 ? 'action' : 'watch',
        title: '45세 미만이 테스트를 끝냄',
        metric: pct(under, g.ageAnswered),
        reading: `나이를 답한 ${g.ageAnswered}명 중 ${under}명은 만 45세 미만입니다. 이 분들은 가입이 되지 않으니 광고비가 사용 패턴으로 이어지지 않습니다.`,
        action: '광고 연령을 45세 이상으로 올립니다. 테스트 결과에서 45세 미만에게는 앱 받기 대신 안내 문장만 보여 줍니다.',
        href: '/dashboard/gyeol',
        hrefLabel: '연령 분포 보기',
      });
    }
  }
  if (g && g.sessionFunnel.completed >= 15) {
    const sf = g.sessionFunnel;
    const down = rate(sf.downloaded, sf.completed);
    if (down != null && down < 0.35) {
      out.push({
        id: 'gyeol-download',
        severity: down < 0.2 ? 'action' : 'watch',
        title: '테스트는 끝내고 앱은 안 받음',
        metric: pct(sf.downloaded, sf.completed),
        reading: `결 유형 테스트를 끝낸 ${sf.completed}세션 중 ${sf.downloaded}개만 다운로드를 눌렀습니다.`,
        action: '결과 화면의 첫 버튼을 앱 받기로 두고, 유형 설명은 그 아래로 내립니다.',
        href: '/dashboard/gyeol',
        hrefLabel: '결 유형 보기',
      });
    }
  }

  const m = src.matching;
  if (m && m.totalWaves >= 10) {
    if (m.responseRate < 50) {
      out.push({
        id: 'wave-wait',
        severity: m.responseRate < 30 ? 'action' : 'watch',
        title: '웨이브가 읽히지 않음',
        metric: `${m.responseRate}%`,
        reading: `웨이브 ${m.totalWaves}건 중 응답은 ${m.acceptedWaves + m.declinedWaves}건입니다. ${m.pendingWaves}건은 아직 대기입니다.`,
        action: '받은 인사를 홈 배지와 알림 한 줄로 올립니다. 목록 안에만 두면 응답이 늘지 않습니다.',
        href: '/dashboard/matching',
        hrefLabel: '웨이브 보기',
      });
    }
    if (m.acceptedWaves >= 8 && m.conversationStartRate < 50) {
      out.push({
        id: 'wave-chat',
        severity: m.conversationStartRate < 30 ? 'action' : 'watch',
        title: '수락 뒤 대화가 안 열림',
        metric: `${m.conversationStartRate}%`,
        reading: `수락된 웨이브 가운데 대화로 이어진 비율이 ${m.conversationStartRate}%입니다. 서로 괜찮다는 뜻까지 갔는데 말문이 없습니다.`,
        action: '수락 직후 대화방을 열고, 첫 문장 예시 하나를 입력칸 위에 둡니다.',
        href: '/dashboard/matching',
        hrefLabel: '대화 전환 보기',
      });
    }
  }

  const outing = src.outing;
  if (outing && outing.closes >= 10) {
    const did = rate(outing.acted, outing.closes);
    if (did != null && did < 0.25) {
      out.push({
        id: 'outing-close',
        severity: did < 0.1 ? 'action' : 'watch',
        title: '갈 곳 시트를 열고 닫음',
        metric: pct(outing.acted, outing.closes),
        reading: `최근 14일 시트를 닫은 ${outing.closes}번 중 그 안에서 뭔가를 한 경우는 ${outing.acted}번입니다. 탭을 연 사람은 ${outing.open}명, 같이 가겠다는 사람은 ${outing.want}명입니다.`,
        action: '시트 맨 위에 “같이 갈래요” 하나만 둡니다. 외부 링크는 그 아래로 내립니다.',
        href: '/dashboard/outings',
        hrefLabel: '갈 곳 퍼널 보기',
      });
    }
  }
  const topChip = outing?.chips[0];
  if (topChip && topChip.count >= 5) {
    out.push({
      id: 'outing-chip',
      severity: 'watch',
      title: '눌러 본 관심',
      metric: topChip.label,
      reading: `갈 곳 필터에서 “${topChip.label}”이 ${topChip.count}번으로 가장 많이 눌렸습니다. 관심의 가장 싼 신호입니다.`,
      action: `이번 주 자리를 “${topChip.label}”로 엽니다. 아무도 안 누른 주제로 자리를 늘리지 않습니다.`,
      href: '/dashboard/outings',
      hrefLabel: '관심 칩 보기',
    });
  }

  const ch = src.churn;
  const topReason = ch?.reasons[0];
  if (ch && topReason && ch.total >= 5 && topReason.count / ch.total >= 0.3) {
    const fix = CHURN_FIX[topReason.code] ?? CHURN_FIX.other;
    const d0 = ch.buckets[0];
    out.push({
      id: 'churn',
      severity: topReason.count / ch.total >= 0.45 || (d0?.count ?? 0) >= ch.total * 0.4 ? 'action' : 'watch',
      title: `떠나는 이유 · ${topReason.label}`,
      metric: pct(topReason.count, ch.total),
      reading: `탈퇴 사유 ${ch.total}건 중 ${topReason.count}건이 “${topReason.label}”입니다.`
        + (d0 && d0.count > 0 ? ` 당일 이탈은 ${d0.count}건${d0.top ? `, 그중 1위도 “${d0.top}”` : ''}입니다.` : ''),
      action: fix.action,
      href: fix.href,
      hrefLabel: fix.hrefLabel,
    });
  }

  let list = out;
  if (list.some((f) => f.id === 'lurker-step')) {
    list = list.filter((f) => f.id !== 'browse-only');
  }
  list.sort((x, y) => SEV_ORDER[x.severity] - SEV_ORDER[y.severity] || x.title.localeCompare(y.title, 'ko'));
  const urgent = list.filter((f) => f.severity !== 'good');
  const tips = list.filter((f) => f.severity === 'good');
  if (urgent.length === 0) return list.slice(0, 4);
  return [...urgent, ...tips.slice(0, 1)];
}

function FixBoard({ fixes, pending }: { fixes: Fix[]; pending: boolean }) {
  const actionCount = fixes.filter((f) => f.severity === 'action').length;
  return (
    <section>
      <div className="mb-3">
        <h2 className="text-base font-bold text-gray-900">고칠 곳</h2>
        <p className="mt-0.5 text-xs text-gray-400">
          {fixes.length === 0
            ? (pending ? '패턴을 모으는 중입니다.' : '판단할 만큼 표본이 아직 없습니다.')
            : actionCount > 0
              ? `지금 손댈 곳 ${actionCount}개. 위에서부터 보면 됩니다.`
              : '당장 손댈 곳은 없습니다. 아래는 자리를 열 때 쓸 신호입니다.'}
        </p>
      </div>
      {fixes.length > 0 && (
        <div className="space-y-3">
          {fixes.map((f) => {
            const style = SEV_STYLE[f.severity];
            return (
              <article key={f.id} className={`rounded-2xl border p-4 ${style.card}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${style.chip}`}>
                      {style.label}
                    </span>
                    <h3 className="mt-2 text-sm font-bold text-gray-900">{f.title}</h3>
                  </div>
                  <p className="shrink-0 text-right text-lg font-bold tabular-nums text-gray-900">{f.metric}</p>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-gray-700">{f.reading}</p>
                <p className="mt-2 text-sm font-medium leading-relaxed text-gray-900">{f.action}</p>
                <Link href={f.href} className="mt-2 inline-block text-xs font-medium text-green-700 hover:underline">
                  {f.hrefLabel}
                </Link>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
