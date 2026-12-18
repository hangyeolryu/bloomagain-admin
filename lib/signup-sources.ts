// 가입 유입 집계 — 최근 가입이 어디서 왔는지.
//
// 앱 어드민의 같은 탭(bloomagain-korea/lib/features/admin/signup_sources_tab.dart,
// SignupSourceStats.fromDocs)을 TypeScript로 옮겼다. 두 어드민이 같은 숫자를
// 보여야 하므로 규칙을 바꿀 땐 양쪽을 같이 고친다.
//
// 데이터는 Firestore `users`(가입 시각·기기·로그인 방식·인증 단계)와
// `users/{uid}/analytics_milestones/milestones`(온보딩 "어디서 알게 되셨어요?"
// 자가응답)뿐이다. 광고 플랫폼이 주장하는 설치 수나 GA4 유입원은 여기 없다 —
// 그건 BigQuery(bloomagain-korea.analytics_502323304)에서 본다.
//
// 잡음 처리: 안드로이드 에뮬레이터(`sdk_gphone…`)에서 만든 계정은 플레이
// 콘솔 사전 테스트나 개발 기기일 가능성이 커서 따로 세고 본 집계에서 뺀다.
// 봇(`isBot`)도 뺀다. 탈퇴 계정은 가입은 가입이라 세되 수를 따로 보여 준다.

import {
  Timestamp,
  collection,
  collectionGroup,
  getDocs,
  limit,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { StatWarning } from '@/components/ui/StatWarnings';
import { normalizeAcquisitionChannel } from '@/lib/acquisition-channels';

/** 날짜별 가입 수 (KST 달력 날짜). */
export interface DayCount {
  day: string; // yyyy-MM-dd
  total: number;
  verified: number;
}

/** 한 갈래(채널·플랫폼 등)의 가입/인증 수. */
export interface SliceCount {
  total: number;
  verified: number;
}

export interface SignupSourceStats {
  days: number;
  total: number; // 기간 안 가입 (봇·에뮬레이터 제외)
  verified: number;
  deleted: number;
  emulator: number; // 제외한 에뮬레이터 계정 수
  previousTotal: number; // 바로 앞 같은 길이 기간
  previousVerified: number;
  daily: DayCount[];
  channels: Record<string, SliceCount>; // 채널 value ('' = 미응답)
  platforms: Record<string, SliceCount>;
  authProviders: Record<string, SliceCount>;
  intents: Record<string, SliceCount>;
  unverifiedStages: Record<string, number>; // 미인증이 멈춘 단계
  ageBands: Record<string, SliceCount>;
  genders: Record<string, SliceCount>;
  hours: number[]; // 0..23 (KST)
}

/** users 문서 한 장. `__uid`에 문서 id를 넣어 준다. */
export type SignupUserDoc = Record<string, unknown> & { __uid?: string };

const EMULATOR_RE = /sdk_gphone|emulator|generic_x86|generic_arm|Android SDK built for/i;

export function isEmulatorModel(model: unknown): boolean {
  return typeof model === 'string' && EMULATOR_RE.test(model);
}

/** Firestore Timestamp / Date / ISO 문자열 → Date. 모르는 꼴이면 undefined. */
export function parseDate(v: unknown): Date | undefined {
  if (v == null) return undefined;
  if (v instanceof Timestamp) return v.toDate();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v;
  if (typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  if (typeof v === 'object' && 'toDate' in v && typeof (v as { toDate: unknown }).toDate === 'function') {
    return (v as { toDate: () => Date }).toDate();
  }
  return undefined;
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function kst(d: Date): Date {
  return new Date(d.getTime() + KST_OFFSET_MS);
}

/** KST 달력 날짜 키. */
export function kstDay(d: Date): string {
  const k = kst(d);
  return `${k.getUTCFullYear()}-${String(k.getUTCMonth() + 1).padStart(2, '0')}-${String(k.getUTCDate()).padStart(2, '0')}`;
}

export function ageBand(birthYear: number | undefined, nowYear: number): string {
  if (birthYear == null || birthYear < 1900) return '';
  const age = nowYear - birthYear;
  if (age < 45) return '45 미만';
  if (age < 55) return '45~54';
  if (age < 65) return '55~64';
  return '65 이상';
}

/** 채널 자가응답이 있는 가입자 수 (대개 인증까지 간 사람만 답한다). */
export function answeredCount(s: SignupSourceStats): number {
  return Object.entries(s.channels)
    .filter(([k]) => k !== '')
    .reduce((sum, [, v]) => sum + v.total, 0);
}

export function verifiedRate(s: { total: number; verified: number }): number {
  return s.total === 0 ? 0 : s.verified / s.total;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * 순수 계산 — Firebase 없이 돌아간다. [users]는 `users` 문서 배열(각 문서에
 * `__uid`), [channels]는 uid → 자가응답 채널(날것), [now]는 테스트용 주입.
 */
export function buildSignupSourceStats(
  users: SignupUserDoc[],
  opts: { channels?: Map<string, string>; now?: Date; days?: number } = {},
): SignupSourceStats {
  const days = opts.days ?? 7;
  const channels = opts.channels ?? new Map<string, string>();
  const ref = opts.now ?? new Date();
  const refMs = ref.getTime();
  const sinceMs = refMs - days * 86400000;
  const prevSinceMs = refMs - days * 2 * 86400000;
  const nowYear = kst(ref).getUTCFullYear();

  let total = 0;
  let verified = 0;
  let deleted = 0;
  let emulator = 0;
  let prevTotal = 0;
  let prevVerified = 0;
  const dayMap = new Map<string, [number, number]>(); // day → [total, verified]
  const chan: Record<string, SliceCount> = {};
  const plat: Record<string, SliceCount> = {};
  const auth: Record<string, SliceCount> = {};
  const intents: Record<string, SliceCount> = {};
  const stages: Record<string, number> = {};
  const ages: Record<string, SliceCount> = {};
  const genders: Record<string, SliceCount> = {};
  const hours = new Array<number>(24).fill(0);

  const bump = (m: Record<string, SliceCount>, key: string, v: boolean) => {
    const cur = m[key] ?? { total: 0, verified: 0 };
    m[key] = { total: cur.total + 1, verified: cur.verified + (v ? 1 : 0) };
  };

  for (const d of users) {
    if (d.isBot === true) continue;
    const created = parseDate(d.createdAt);
    if (!created) continue;
    const createdMs = created.getTime();
    if (createdMs < prevSinceMs || createdMs > refMs) continue;

    const isVerified = d.identityVerified === true || d.verified === true;
    const device = d.device;
    const model = device && typeof device === 'object' ? (device as Record<string, unknown>).model : undefined;
    const inWindow = createdMs >= sinceMs;

    if (isEmulatorModel(model)) {
      if (inWindow) emulator++;
      continue;
    }
    if (!inWindow) {
      prevTotal++;
      if (isVerified) prevVerified++;
      continue;
    }

    total++;
    if (isVerified) verified++;
    if (d.isDeleted === true) deleted++;

    const day = kstDay(created);
    const dc = dayMap.get(day) ?? [0, 0];
    dc[0]++;
    if (isVerified) dc[1]++;
    dayMap.set(day, dc);
    hours[kst(created).getUTCHours()]++;

    const uid = d.__uid;
    const rawChannel = uid ? channels.get(uid) : undefined;
    bump(chan, normalizeAcquisitionChannel(rawChannel), isVerified);

    const platform =
      (device && typeof device === 'object' ? str((device as Record<string, unknown>).platform) : undefined) ?? '';
    bump(plat, platform, isVerified);
    bump(auth, str(d.authProvider) ?? '', isVerified);
    bump(intents, str(d.entryIntent) ?? '', isVerified);
    if (!isVerified) {
      const stage = str(d.verificationStage) ?? str(d.onboardingLastPageName) ?? '';
      stages[stage] = (stages[stage] ?? 0) + 1;
    }
    const yob = num(d.legalBirthYear) ?? num(d.yearOfBirth);
    bump(ages, ageBand(yob == null ? undefined : Math.trunc(yob), nowYear), isVerified);
    bump(genders, (str(d.gender) ?? '').toLowerCase(), isVerified);
  }

  const daily: DayCount[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = kstDay(new Date(refMs - i * 86400000));
    const dc = dayMap.get(day) ?? [0, 0];
    daily.push({ day, total: dc[0], verified: dc[1] });
  }

  return {
    days,
    total,
    verified,
    deleted,
    emulator,
    previousTotal: prevTotal,
    previousVerified: prevVerified,
    daily,
    channels: chan,
    platforms: plat,
    authProviders: auth,
    intents,
    unverifiedStages: stages,
    ageBands: ages,
    genders,
    hours,
  };
}

export interface SignupSourceResult {
  stats: SignupSourceStats;
  warnings: StatWarning[];
}

/**
 * 기간(일)별 집계. 앞 기간 비교를 위해 두 배 길이를 읽는다. 자가응답 채널은
 * collectionGroup('analytics_milestones') 한 번으로 모두 읽어 uid에 붙인다
 * (firestore.rules에 어드민 collectionGroup 읽기 룰이 있다 — 결큐 인사이트와
 * 같은 패턴). 읽기에 실패하면 집계를 멈추지 않고 warnings에 담아 화면에 드러낸다.
 */
export async function fetchSignupSourceStats(days: number): Promise<SignupSourceResult> {
  const since = new Date(Date.now() - days * 2 * 86400000);
  const snap = await getDocs(
    query(
      collection(db, 'users'),
      where('createdAt', '>=', Timestamp.fromDate(since)),
      orderBy('createdAt'),
      limit(2000),
    ),
  );
  const users: SignupUserDoc[] = snap.docs.map((d) => ({ ...d.data(), __uid: d.id }));

  const warnings: StatWarning[] = [];
  const channels = new Map<string, string>();
  try {
    const cg = await getDocs(collectionGroup(db, 'analytics_milestones'));
    for (const d of cg.docs) {
      const ch = d.data().acquisition_channel;
      // 문서 경로가 users/{uid}/analytics_milestones/milestones 라 조부모가 곧 uid다.
      const uid = d.ref.parent.parent?.id;
      if (typeof ch === 'string' && ch.trim() && uid) channels.set(uid, ch);
    }
  } catch (e) {
    warnings.push({
      label: '가입 경로 자가응답 (analytics_milestones)',
      message: e instanceof Error ? e.message : String(e),
    });
  }

  return { stats: buildSignupSourceStats(users, { channels, days }), warnings };
}
