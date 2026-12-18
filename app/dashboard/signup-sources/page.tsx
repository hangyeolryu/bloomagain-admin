'use client';

// 가입 유입 — 최근 가입이 어디서 왔는지 한눈에.
//
// 2026-12-18 가입 급증(주 8명 → 40명)의 출처를 매번 스크립트로 뒤지지 않도록
// 앱 어드민에 먼저 넣었고(3.2.50), 같은 집계를 웹에도 둔다. 숫자 규칙은
// lib/signup-sources.ts — 앱 쪽 SignupSourceStats.fromDocs와 같다.

import { useEffect, useState } from 'react';
import Header from '@/components/layout/Header';
import LoadingSpinner from '@/components/ui/LoadingSpinner';
import StatWarnings from '@/components/ui/StatWarnings';
import { ACQUISITION_CHANNEL_LABELS } from '@/lib/acquisition-channels';
import {
  answeredCount,
  fetchSignupSourceStats,
  verifiedRate,
  type SignupSourceResult,
  type SignupSourceStats,
  type SliceCount,
} from '@/lib/signup-sources';

type Days = 7 | 14 | 30;

const GREEN = '#1F4E3D';
const PINK = '#EC4899';

export default function SignupSourcesPage() {
  const [days, setDays] = useState<Days>(7);
  const [tick, setTick] = useState(0);
  // 어느 기간·몇 번째 요청의 결과인지 같이 들고 있다. 기간을 바꾸거나 새로
  // 고치면 결과가 낡은 것이라 그 자체로 '불러오는 중'이 된다.
  const [result, setResult] = useState<
    { days: Days; tick: number; value: SignupSourceResult | null; error?: string } | null
  >(null);

  useEffect(() => {
    let cancelled = false;
    fetchSignupSourceStats(days)
      .then((value) => {
        if (!cancelled) setResult({ days, tick, value });
      })
      .catch((e) => {
        if (!cancelled) {
          setResult({ days, tick, value: null, error: e instanceof Error ? e.message : String(e) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [days, tick]);

  const loading = result === null || result.days !== days || result.tick !== tick;
  const s = loading ? null : result?.value?.stats ?? null;

  return (
    <div className="space-y-6">
      <Header
        title="가입 유입"
        subtitle="최근 가입이 어디서 왔는지. 우리 DB 기준(봇·에뮬레이터 제외)."
        action={
          <button
            type="button"
            onClick={() => setTick((n) => n + 1)}
            className="rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            새로고침
          </button>
        }
      />

      <div className="flex gap-2">
        {([7, 14, 30] as Days[]).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setDays(d)}
            className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
              days === d
                ? 'bg-emerald-600 text-white'
                : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            최근 {d}일
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : !result?.value || !s ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          불러오기 오류: {result?.error ?? '알 수 없음'}
        </div>
      ) : (
        <>
          {result.value.warnings.length > 0 && <StatWarnings warnings={result.value.warnings} />}

          <HeadlineCard s={s} />
          <DailyCard s={s} />
          <ChannelCard s={s} />
          <SliceCard
            title="플랫폼"
            subtitle="가입 기기. 광고가 안드로이드만 돌 때 iOS 가입은 자연 유입으로 본다."
            slices={s.platforms}
            label={(k) => (k === '' ? '미상' : k)}
          />
          <SliceCard
            title="로그인 방식"
            slices={s.authProviders}
            label={(k) => AUTH_LABELS[k] ?? k}
          />
          <SliceCard
            title="들어온 이유 (entryIntent)"
            subtitle="온보딩 첫 화면에서 고른 것. 비어 있으면 그 전에 멈춘 사람."
            slices={s.intents}
            label={(k) => INTENT_LABELS[k] ?? k}
          />
          <StageCard s={s} />
          <SliceCard
            title="나이대 × 성별"
            subtitle="본인인증 전엔 비어 있다."
            slices={mergeAgeGender(s)}
            label={(k) => (k === '' ? '미상 (인증 전)' : k)}
          />
          <HoursCard s={s} />

          <p className="rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-gray-800">
            여기 숫자는 우리 DB 기준(봇·에뮬레이터 제외). 광고 플랫폼이 말하는 &ldquo;설치 N건&rdquo;과
            GA4 유입원은 여기 없다 — 구글 애즈·메타의 설치 주장과 실제 인증 전환은 BigQuery
            (<code className="rounded bg-white px-1">bloomagain-korea.analytics_502323304</code>, GA4 first_open →
            verification_completed)에서 맞춰 본다.
          </p>
        </>
      )}
    </div>
  );
}

// ── 라벨 ─────────────────────────────────────────────────────────────────

const AUTH_LABELS: Record<string, string> = {
  '': '미상',
  kakao: '카카오',
  'google.com': '구글',
  'apple.com': '애플',
};

const INTENT_LABELS: Record<string, string> = {
  '': '고르기 전 이탈',
  seats: '자리에 가 보고 싶어서',
  talk: '이야기 나누고 싶어서',
  read: '구경하려고',
};

const STAGE_LABELS: Record<string, string> = {
  '': '단계 기록 없음',
  intro_viewed: '인증 소개만 봄',
  started: '인증 시작',
  failed: '인증 실패',
  abandoned: '인증 도중 이탈',
  seat_peek: '자리만 둘러봄',
  verified: '인증됨',
  terms_agreement: '약관 화면에서 멈춤',
  photo_upload: '사진 올리기에서 멈춤',
  door_gate: '문 앞(door gate)에서 멈춤',
  nice_verification: '본인인증 화면에서 멈춤',
  nice_verification_intro: '본인인증 소개에서 멈춤',
};

function mergeAgeGender(s: SignupSourceStats): Record<string, SliceCount> {
  // 나이대와 성별은 따로 집계돼 있어 화면에서는 두 줄로 붙여 보여 준다.
  const out: Record<string, SliceCount> = {};
  for (const [k, v] of Object.entries(s.ageBands)) out[k === '' ? '' : `나이 ${k}`] = v;
  for (const [k, v] of Object.entries(s.genders)) {
    const label = k === 'female' ? '여성' : k === 'male' ? '남성' : '';
    if (label) out[label] = v;
  }
  return out;
}

// ── 카드들 ────────────────────────────────────────────────────────────────

function Card({ children }: { children: React.ReactNode }) {
  return <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">{children}</section>;
}

function CardTitle({ children, sub }: { children: React.ReactNode; sub?: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-base font-bold text-gray-900">{children}</h2>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  );
}

function BarRow({
  label, value, max, trailing, color,
}: { label: string; value: number; max: number; trailing: string; color: string }) {
  const frac = max === 0 ? 0 : value / max;
  return (
    <div className="mb-2.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-gray-800">{label}</span>
        <span className="shrink-0 text-xs tabular-nums text-gray-500">{trailing}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded bg-gray-200">
        <div className="h-full rounded" style={{ width: `${frac * 100}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

function HeadlineCard({ s }: { s: SignupSourceStats }) {
  const diff = s.total - s.previousTotal;
  const ratio = s.previousTotal === 0 ? null : s.total / s.previousTotal;
  const trend =
    s.previousTotal === 0
      ? `앞 ${s.days}일 가입 없음`
      : `앞 ${s.days}일 ${s.previousTotal}명 → ${diff >= 0 ? '+' : ''}${diff}명${
          ratio == null ? '' : ` (${ratio.toFixed(1)}배)`
        }`;
  return (
    <Card>
      <CardTitle>최근 {s.days}일 가입</CardTitle>
      <div className="flex flex-wrap items-end gap-3">
        <span className="text-4xl font-bold tabular-nums text-gray-900">{s.total}명</span>
        <span className={`pb-1 text-sm ${diff > 0 ? 'text-green-700' : 'text-gray-500'}`}>{trend}</span>
      </div>
      <p className="mt-2 text-sm text-gray-800">
        본인인증 {s.verified}명 ({Math.round(verifiedRate(s) * 100)}%) · 앞 기간 인증 {s.previousVerified}명
        {s.deleted > 0 && <> · 탈퇴 {s.deleted}명</>}
      </p>
      {s.emulator > 0 && (
        <p className="mt-1 text-xs text-gray-500">
          에뮬레이터 계정 {s.emulator}개는 뺐다 (사전 테스트·개발 기기로 추정).
        </p>
      )}
    </Card>
  );
}

function DailyCard({ s }: { s: SignupSourceStats }) {
  const max = s.daily.reduce((m, d) => Math.max(m, d.total), 0);
  const showEvery = s.daily.length > 14 ? 5 : s.daily.length > 7 ? 2 : 1;
  return (
    <Card>
      <CardTitle sub="진한 부분이 본인인증까지 간 사람. KST 날짜.">일별 가입</CardTitle>
      <div className="flex h-44 items-stretch gap-1">
        {s.daily.map((d, i) => {
          const h = max === 0 ? 2 : Math.max(2, (d.total / max) * 100);
          const vFrac = d.total === 0 ? 0 : d.verified / d.total;
          return (
            <div key={d.day} className="flex min-w-0 flex-1 flex-col items-center">
              <span className="h-4 text-[10px] tabular-nums text-gray-500">{d.total > 0 ? d.total : ''}</span>
              <div className="flex w-full flex-1 items-end">
                <div className="flex w-full flex-col overflow-hidden rounded" style={{ height: `${h}%` }}>
                  <div style={{ flex: 1 - vFrac, backgroundColor: `${GREEN}40` }} />
                  <div style={{ flex: vFrac, backgroundColor: GREEN }} />
                </div>
              </div>
              <span className="mt-1 h-3 truncate text-[9px] text-gray-500">
                {i % showEvery === 0 || i === s.daily.length - 1 ? d.day.slice(5).replace('-', '/') : ''}
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function ChannelCard({ s }: { s: SignupSourceStats }) {
  const entries = Object.entries(s.channels).sort((a, b) => {
    if ((a[0] === '') !== (b[0] === '')) return a[0] === '' ? 1 : -1;
    return b[1].total - a[1].total;
  });
  const max = entries.reduce((m, [, v]) => Math.max(m, v.total), 0);
  return (
    <Card>
      <CardTitle
        sub={`프로필 설정 단계에서 묻기 때문에 대개 인증까지 간 사람만 답한다. 답한 사람 ${answeredCount(s)}명 / 인증 ${s.verified}명.`}
      >
        어디서 알게 되셨어요? (자가응답)
      </CardTitle>
      {entries.length === 0 ? (
        <p className="text-xs text-gray-500">기간 안 가입이 없어요.</p>
      ) : (
        entries.map(([k, v]) => (
          <BarRow
            key={k || '_none'}
            label={k === '' ? '미응답 (대부분 인증 전 이탈)' : ACQUISITION_CHANNEL_LABELS[k] ?? k}
            value={v.total}
            max={max}
            trailing={k === '' ? `${v.total}명` : `${v.total}명 · 인증 ${v.verified}`}
            color={k === '' ? '#9CA3AF' : PINK}
          />
        ))
      )}
    </Card>
  );
}

function SliceCard({
  title, subtitle, slices, label,
}: {
  title: string;
  subtitle?: string;
  slices: Record<string, SliceCount>;
  label: (key: string) => string;
}) {
  const entries = Object.entries(slices).sort((a, b) => b[1].total - a[1].total);
  const max = entries.reduce((m, [, v]) => Math.max(m, v.total), 0);
  return (
    <Card>
      <CardTitle sub={subtitle}>{title}</CardTitle>
      {entries.length === 0 ? (
        <p className="text-xs text-gray-500">기간 안 가입이 없어요.</p>
      ) : (
        entries.map(([k, v]) => (
          <BarRow
            key={k || '_none'}
            label={label(k)}
            value={v.total}
            max={max}
            trailing={`${v.total}명 · 인증 ${v.verified}`}
            color={GREEN}
          />
        ))
      )}
    </Card>
  );
}

function StageCard({ s }: { s: SignupSourceStats }) {
  const entries = Object.entries(s.unverifiedStages).sort((a, b) => b[1] - a[1]);
  const max = entries.reduce((m, [, v]) => Math.max(m, v), 0);
  const unverified = s.total - s.verified;
  return (
    <Card>
      <CardTitle sub="verificationStage 기준. 광고로 들어온 사람이 많을수록 여기 쌓인다.">
        인증 못 한 {unverified}명은 어디서 멈췄나
      </CardTitle>
      {entries.length === 0 ? (
        <p className="text-xs text-gray-500">모두 인증했어요.</p>
      ) : (
        entries.map(([k, v]) => (
          <BarRow key={k || '_none'} label={STAGE_LABELS[k] ?? k} value={v} max={max} trailing={`${v}명`} color="#FB923C" />
        ))
      )}
    </Card>
  );
}

function HoursCard({ s }: { s: SignupSourceStats }) {
  const max = s.hours.reduce((m, v) => Math.max(m, v), 0);
  return (
    <Card>
      <CardTitle sub="광고 집행 시간대와 맞춰 보면 어느 광고가 실제 가입을 만드는지 짐작할 수 있다.">
        가입 시간대 (KST)
      </CardTitle>
      <div className="flex h-20 items-stretch gap-0.5">
        {s.hours.map((v, h) => (
          <div key={h} className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-1 items-end">
              <div
                className="w-full rounded-sm"
                style={{
                  height: `${max === 0 ? 4 : Math.max(4, (v / max) * 100)}%`,
                  backgroundColor: v === 0 ? '#D1D5DB' : GREEN,
                }}
                title={`${h}시 ${v}명`}
              />
            </div>
            <span className="mt-1 h-3 text-[9px] text-gray-500">{h % 6 === 0 ? h : ''}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
