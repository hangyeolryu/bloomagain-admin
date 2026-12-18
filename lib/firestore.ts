import {
  collection,
  collectionGroup,
  getDocs,
  getDoc,
  doc,
  addDoc,
  setDoc,
  deleteDoc,
  query,
  orderBy,
  limit,
  where,
  startAfter,
  updateDoc,
  Timestamp,
  onSnapshot,
  QuerySnapshot,
  QueryDocumentSnapshot,
  DocumentData,
  arrayRemove,
  arrayUnion,
  increment,
  documentId,
  getCountFromServer,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore';

// Cursor-based pagination result
export type PaginatedResult<T> = {
  items: T[];
  lastDoc: QueryDocumentSnapshot | null;
};
import { db } from './firebase';
import type { AdminRole, UserProfile, Circle, CircleEvent, Report, AdminAlert, SuspiciousMessage, DashboardStats, UserActivity, Announcement, AnnouncementType, Wave, Conversation, DeleteRequest, DeleteRequestStatus, SupportInquiry, SupportInquiryStatus } from '@/types';

// ─── Admin Account Management ────────────────────────────────────────────────

export interface AdminRecord {
  email: string;
  role: AdminRole;
  addedBy: string;
  addedAt: Date;
  active: boolean;
  displayName?: string;
}

export async function getAdmins(): Promise<AdminRecord[]> {
  const snap = await getDocs(collection(db, 'admins'));
  return snap.docs.map((d) => ({
    email: d.id,
    role: 'viewer' as AdminRole,
    ...d.data(),
    addedAt: toDate(d.data().addedAt) ?? new Date(),
  })) as AdminRecord[];
}

export async function addAdmin(email: string, role: AdminRole, addedByEmail: string, displayName?: string) {
  const key = email.toLowerCase().trim();
  await setDoc(doc(db, 'admins', key), {
    email: key,
    role,
    addedBy: addedByEmail,
    addedAt: Timestamp.now(),
    active: true,
    ...(displayName ? { displayName } : {}),
  });
}

export async function updateAdminRole(email: string, role: AdminRole) {
  await updateDoc(doc(db, 'admins', email.toLowerCase()), { role });
}

export async function deactivateAdmin(email: string) {
  await updateDoc(doc(db, 'admins', email.toLowerCase()), { active: false });
}

export async function reactivateAdmin(email: string) {
  await updateDoc(doc(db, 'admins', email.toLowerCase()), { active: true });
}

export async function removeAdmin(email: string) {
  await deleteDoc(doc(db, 'admins', email.toLowerCase()));
}

function toDate(val: unknown): Date | undefined {
  if (!val) return undefined;
  if (val instanceof Timestamp) return val.toDate();
  if (val instanceof Date) return val;
  return undefined;
}

// ─── 티타임(고정 슬롯) 예약 명단 ─────────────────────────────────────────────
// 앱의 teatime_signup_sheet가 teatime_signups/{eventId}__{uid}에 쓴다.
// 누가 오는지 명단을 보고 장소 확정·문자 안내에 쓴다.
export interface TeatimeSignup {
  id: string;
  eventId: string;
  uid: string;
  name?: string;
  region?: string;
  gender?: string;
  status?: string;
  createdAt?: Date;
  /** 신청 후 탈퇴한 사람. 정원·성비에서 빼야 한다. */
  withdrawn?: boolean;
  /**
   * 자리 구성 선호 (신청 시트에서 본인이 고름). same_gender를 고른 분이
   * 있는 자리에는 반대 성별 공지를 보내지 않는 게 운영 원칙. 없으면 무관.
   */
  compositionPref?: 'same_gender' | 'mixed_ok';

  /**
   * 참석 상태. 신청과 참석은 다르다 — 무료에 보증금도 없어서 신청이 곧
   * 참석이 아니다. 8/19 자리도 신청 6명 중 1명은 탈퇴, 1명은 확인 문자에
   * 무응답이었다. 실제로 몇 분이 오시는지를 남겨야 다음 자리 정원을
   * 추측이 아니라 숫자로 정할 수 있다.
   *
   *   pending  아직 안 물어봄
   *   coming   오신다고 답함
   *   cant     못 오신다고 답함
   *   attended 실제로 오심
   *   noshow   온다고 했는데 안 오심
   */
  attendance?: 'pending' | 'coming' | 'cant' | 'attended' | 'noshow';
  attendanceAt?: Date;
  /**
   * 본인이 당일 앱에서 누른 '도착했어요' 시각. 운영자가 자리에 없는 모임의
   * 참석 근거. 운영자 기록(attendance)이 있으면 그쪽이 우선.
   */
  selfCheckInAt?: Date;
  /** 체크인 시 위치가 장소 500m 안이었는지. false면 좌표 없는 자리의 무검증 체크인. */
  selfCheckInVerified?: boolean;
  selfCheckInDistanceM?: number;
  /** 확인 문자를 보낸 시각. 두 번 보내지 않으려고 남긴다. */
  confirmSentAt?: Date;
  /** 본인이 신청을 취소한 시각 (status='cancelled'일 때). */
  cancelledAt?: Date;
  /** 취소하며 고른 이유. 앱이 묻기 시작한 빌드(3.1.35+)부터만 있다. */
  cancelReason?: string;
}

export type AttendanceStatus = NonNullable<TeatimeSignup['attendance']>;

/**
 * 신청 취소 — 회원이 전화·현장에서 못 온다고 알려오면 운영자가 대신 취소한다.
 * 삭제가 아니라 status='cancelled' (서버 집계가 취소를 빼고 세어 자리가 열린다).
 */
export async function cancelSignup(signupId: string, byUid?: string): Promise<void> {
  await updateDoc(doc(db, 'teatime_signups', signupId), {
    status: 'cancelled',
    cancelledAt: serverTimestamp(),
    cancelledBy: byUid ?? 'admin',
  });
}


/**
 * 장소 대장 — 자리를 열 때마다 네이버에서 장소를 새로 찾고 좌표를 뽑고
 * 안내문을 새로 쓰던 일을 없앤다. 한 번 적어두면 다음 자리는 "장소 고르고
 * 날짜 넣기"로 끝난다. 자동화의 첫 재료(2026-08-20).
 */
export interface Venue {
  id: string;
  name: string;
  area: string;                 // 동네 · 가까운 역
  type?: 'exhibition' | 'brunch' | 'cafe' | 'walk' | 'movie' | string;
  lat?: number;
  lng?: number;
  mapUrl?: string;
  needsReservation?: boolean;
  reservationNote?: string;     // 예약 방법·주의점
  priceNote?: string;           // 1인 비용
  suggestedCapacity?: number;
  visited?: boolean;            // 가본 곳인지
  visitedAt?: string;           // 다녀온 날 (YYYY-MM-DD)
  notes?: string;

  // ── 콘텐츠용 ────────────────────────────────────────────────────────────
  // 장소를 글·인스타로 소개하려면 여기까지 채워야 한다.
  //
  // ⚠️ photos는 **직접 찍은 사진만** 넣는다. 장소의 공식 이미지를 가져다 쓰는
  // 것은 출처를 남겨도 사용 허락이 되지 않는다(저작권법상 출처 표시는 인용의
  // 조건 중 하나일 뿐이고, 마케팅 게시물은 인용으로 보기 어렵다). 장소에서
  // 직접 허락받은 경우에만 photoCredit에 그 사실을 적고 쓴다.
  photos?: string[];            // Storage 경로 또는 URL
  photoCredit?: string;         // 비워두면 티타 직접 촬영. 받은 사진이면 출처·허락 여부
  // 45+ 관점의 접근성 메모. 예쁜 곳 소개는 어디에나 있지만 이건 티타만 쓴다.
  seatsFour?: boolean;          // 넷이 마주 앉을 자리가 있나
  hasBackrest?: boolean;        // 등받이 있는 의자인가 (스툴이면 한 시간이 힘들다)
  stepFree?: boolean;           // 계단 없이 들어갈 수 있나
  quietEnough?: boolean;        // 옆자리 소리에 대화가 묻히지 않나
  brightEnough?: boolean;       // 메뉴판이 보일 만큼 밝은가
  walkMinutes?: number;         // 역에서 도보 몇 분
  accessNotes?: string;         // 위 항목으로 안 담기는 것 (언덕, 화장실 위치 등)
}

export async function getVenues(): Promise<Venue[]> {
  const snap = await getDocs(collection(db, 'venues'));
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<Venue, 'id'>) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveVenue(id: string, v: Omit<Venue, 'id'>): Promise<void> {
  await setDoc(
    doc(db, 'venues', id),
    { ...v, updatedAt: serverTimestamp() },
    { merge: true },
  );
}

/** 참석 상태를 기록한다. 누가 언제 눌렀는지도 남긴다. */
export async function setSignupAttendance(
  signupId: string,
  attendance: AttendanceStatus,
  adminUid?: string,
): Promise<void> {
  await updateDoc(doc(db, 'teatime_signups', signupId), {
    attendance,
    attendanceAt: serverTimestamp(),
    ...(adminUid ? { attendanceBy: adminUid } : {}),
  });
}

/** 확인 문자를 보냈다고 표시한다. 발송 자체는 sendOfficialDm이 한다. */
export async function markConfirmSent(signupId: string): Promise<void> {
  await updateDoc(doc(db, 'teatime_signups', signupId), {
    confirmSentAt: serverTimestamp(),
  });
}

// ─── 자리 제안 ───────────────────────────────────────────────────────────────
// 회원이 앱에서 낸 "이런 자리 열어주세요". 승인해서 정식 자리로 열기 전까지는
// 회원끼리 서로 못 본다(유인·스캠 방지). 여기가 유일한 열람 창구다.

export interface SeatProposal {
  id: string;
  uid: string;
  nickname?: string;
  activity?: string;
  region?: string;
  timeSlots: string[];
  /** 제안한 분이 직접 고른, 나오실 수 있는 날 (YYYY-MM-DD). 없을 수 있다. */
  preferredDates?: string[];
  note?: string;
  /** 제안자가 고른 자리 구성. 결큐 답이 아니라 이게 그 자리의 규칙이 된다. */
  genderPref?: 'women' | 'men' | 'any';
  agePref?: 'near' | 'wide' | 'any';
  /** 제안자 = 그 자리의 리더. 승인 시 세션으로 넘어간다. */
  leaderUid?: string;
  leaderName?: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt?: Date;
  sessionId?: string;
}

/**
 * 자리 제안 **입구** 퍼널 — 링크를 몇 명이 보고, 몇 명이 눌렀나.
 *
 * 제안 카드(아래)는 제출된 것만 보여줘서, 제출 0건일 때 "아무도 원하지
 * 않는다"인지 "아무도 못 봤다"인지 구분이 안 됐다. 실제로 2026-08-14 확인
 * 결과 노출 전부가 운영자 본인 계정이었다 — 그 빌드가 유저에게 아직 안 간
 * 것. 이 구분이 없으면 버튼을 키우는 헛수고를 하게 된다.
 *
 * uniqueViewers를 함께 주는 이유: 같은 사람이 홈을 열 때마다 노출이 쌓이므로
 * 총 노출만 보면 부풀려 읽힌다.
 */
export async function getSeatProposalFunnel(): Promise<{
  shown: number; tapped: number; uniqueViewers: number;
}> {
  const snap = await getDocs(query(
    collection(db, 'teatime_funnel'),
    where('eventId', '==', 'seat_proposal'),
  ));
  let shown = 0; let tapped = 0;
  const viewers = new Set<string>();
  snap.forEach((d) => {
    const x = d.data();
    if (x.phase === 'cardShown') { shown++; viewers.add((x.uid as string) ?? ''); }
    if (x.phase === 'cardTap') tapped++;
  });
  return { shown, tapped, uniqueViewers: viewers.size };
}

/** 자리 하나의 깔때기. 고유 인원과 총 횟수를 함께 준다 — 같은 사람이 홈을
 * 열 때마다 노출이 쌓여서, 총 횟수만 보면 부풀려 읽힌다. */
export interface TeatimeFunnel {
  shown: number;        // 카드 노출 횟수
  viewers: number;      // 카드를 본 고유 인원
  tapped: number;       // 카드를 눌러 시트를 연 고유 인원
  closed: number;       // 시트를 열었다가 그냥 닫은 횟수
  signup: number;       // 신청까지 간 횟수
}

/**
 * 자리별 깔때기. teatime_funnel 전체를 한 번 읽어 eventId로 묶는다.
 *
 * "본 사람은 많은데 아무도 안 눌렀다"와 "눌러는 봤는데 다 그냥 닫았다"는
 * 완전히 다른 문제다. 앞은 카드가 안 끌린 것이고, 뒤는 안내를 보고 마음이
 * 식은 것이다. 고칠 곳이 다르니 나눠서 보여준다.
 */
/** 자리를 열어보고 그냥 닫은 이유. 회원이 직접 고른 값이다. */
export interface CloseReasonSummary {
  total: number;
  byReason: { key: string; label: string; count: number }[];
  byEvent: { eventId: string; count: number }[];
  /** 사람 단위 원본 — 자리별로 "누가 어떤 이유로 '이번엔 못 가요'를 골랐나". */
  rows: { uid: string; eventId: string; key: string; label: string; createdAt?: Date }[];
}

const CLOSE_REASON_LABEL: Record<string, string> = {
  date_time: '날짜·시간이 안 맞아요',
  far: '가기에 멀어요',
  first_time: '처음이라 망설여져요',
  few_people: '오시는 분이 적어서',
  cost: '비용이 부담돼요',
  browsing: '그냥 둘러봤어요',
};

/**
 * 왜 열어보고 안 하는지 — 숫자로는 알 수 없던 것.
 *
 * 8/26 자리를 열 명이 열어보고 아무도 신청하지 않았는데, 이틀 동안 도달·주말·
 * 자리 부족을 차례로 의심하고 셋 다 틀렸다. 이유를 아는 사람은 닫은 본인뿐이라
 * 직접 여쭤보기로 했다(2026-08-23).
 *
 * '그냥 둘러봤어요'를 따로 세는 게 중요하다 — 그걸 거절로 세면 문제를 실제보다
 * 크게 본다.
 */
export async function getCloseReasons(): Promise<CloseReasonSummary> {
  const snap = await getDocs(collection(db, 'seat_close_reasons'));
  const byReason = new Map<string, number>();
  const byEvent = new Map<string, number>();
  const rows: CloseReasonSummary['rows'] = [];
  snap.forEach((d) => {
    const x = d.data();
    const r = (x.reason as string) ?? '(없음)';
    byReason.set(r, (byReason.get(r) ?? 0) + 1);
    const e = (x.eventId as string) ?? '(없음)';
    byEvent.set(e, (byEvent.get(e) ?? 0) + 1);
    rows.push({
      uid: (x.uid as string) ?? '',
      eventId: e,
      key: r,
      label: CLOSE_REASON_LABEL[r] ?? r,
      createdAt: toDate(x.createdAt),
    });
  });
  return {
    total: snap.size,
    rows,
    byReason: [...byReason.entries()]
      .map(([key, count]) => ({ key, label: CLOSE_REASON_LABEL[key] ?? key, count }))
      .sort((a, b) => b.count - a.count),
    byEvent: [...byEvent.entries()]
      .map(([eventId, count]) => ({ eventId, count }))
      .sort((a, b) => b.count - a.count),
  };
}

export async function getTeatimeFunnelByEvent(): Promise<Record<string, TeatimeFunnel>> {
  const snap = await getDocs(collection(db, 'teatime_funnel'));
  const out: Record<string, TeatimeFunnel> = {};
  const viewers: Record<string, Set<string>> = {};
  const tappers: Record<string, Set<string>> = {};
  snap.forEach((d) => {
    const x = d.data();
    const id = (x.eventId as string) ?? '';
    if (!id) return;
    out[id] ??= { shown: 0, viewers: 0, tapped: 0, closed: 0, signup: 0 };
    viewers[id] ??= new Set();
    tappers[id] ??= new Set();
    const uid = (x.uid as string) ?? '';
    switch (x.phase) {
      case 'cardShown': out[id].shown++; if (uid) viewers[id].add(uid); break;
      case 'cardTap': if (uid) tappers[id].add(uid); break;
      case 'sheetClose': out[id].closed++; break;
      case 'signup': out[id].signup++; break;
      default: break;
    }
  });
  for (const id of Object.keys(out)) {
    out[id].viewers = viewers[id].size;
    out[id].tapped = tappers[id].size;
  }
  return out;
}

/** 자리 하나를 본 한 사람의 행적 — 명단에 이름·머문 시간으로 풀어 보여주는 재료. */
export interface TeatimeViewerDetail {
  uid: string;
  opened: boolean;   // 카드를 눌러 시트를 열어봤나
  dwellMs: number;   // 시트를 열어 둔 시간 합. 닫힘 기록이 없는 열람은 못 센다.
  signedUp: boolean;
}

/**
 * 자리별 '본 사람' 상세. 깔때기(getTeatimeFunnelByEvent)가 숫자만 준다면
 * 이건 사람 단위다 — 누가 봤고, 열어서 얼마나 머물렀고, 신청까지 갔는지.
 *
 * 머문 시간은 cardTap→(sheetClose|signup) 시각 차를 짝지어 합산한다.
 * 앱을 끄거나 백그라운드로 나가면 닫힘이 안 남으므로 짝 없는 탭은 버리고,
 * 한 번의 열람은 30분에서 자른다 — 켜둔 채 잔 시간을 머문 시간으로 세지 않게.
 */
export async function getTeatimeViewerDetails(): Promise<Record<string, TeatimeViewerDetail[]>> {
  const snap = await getDocs(collection(db, 'teatime_funnel'));
  // eventId → uid → 시각순 이벤트
  const byKey = new Map<string, { phase: string; at: number }[]>();
  snap.forEach((d) => {
    const x = d.data();
    const eventId = (x.eventId as string) ?? '';
    const uid = (x.uid as string) ?? '';
    const at = toDate(x.createdAt)?.getTime();
    if (!eventId || !uid || !at) return;
    const key = `${eventId}\u0000${uid}`;
    (byKey.get(key) ?? byKey.set(key, []).get(key)!).push({ phase: x.phase as string, at });
  });

  const MAX_ONE_OPEN_MS = 30 * 60 * 1000;
  const out: Record<string, TeatimeViewerDetail[]> = {};
  for (const [key, events] of byKey) {
    const [eventId, uid] = key.split('\u0000');
    events.sort((a, b) => a.at - b.at);
    let opened = false; let signedUp = false; let dwellMs = 0;
    let openAt: number | null = null;
    for (const e of events) {
      if (e.phase === 'cardTap') { opened = true; openAt = e.at; }
      else if (e.phase === 'sheetClose' || e.phase === 'signup') {
        if (e.phase === 'signup') signedUp = true;
        if (openAt != null) {
          dwellMs += Math.min(e.at - openAt, MAX_ONE_OPEN_MS);
          openAt = null;
        }
      }
    }
    (out[eventId] ??= []).push({ uid, opened, dwellMs, signedUp });
  }
  // 열어본 사람 먼저, 그 안에서 오래 머문 순.
  for (const id of Object.keys(out)) {
    out[id].sort((a, b) => Number(b.opened) - Number(a.opened) || b.dwellMs - a.dwellMs);
  }
  return out;
}

export async function getSeatProposals(): Promise<SeatProposal[]> {
  // status 단일 필드 쿼리 + 클라 정렬 — 복합 인덱스 없이 간다(문서 수가 적다).
  const snap = await getDocs(collection(db, 'seat_proposals'));
  return snap.docs
    .map((d) => {
      const x = d.data();
      return {
        id: d.id,
        uid: (x.uid as string) ?? '',
        nickname: x.nickname as string | undefined,
        activity: x.activity as string | undefined,
        region: x.region as string | undefined,
        timeSlots: (x.timeSlots as string[]) ?? [],
      genderPref: x.genderPref as SeatProposal['genderPref'],
      agePref: x.agePref as SeatProposal['agePref'],
      leaderUid: x.leaderUid as string | undefined,
      leaderName: x.leaderName as string | undefined,
        note: x.note as string | undefined,
        status: (x.status as SeatProposal['status']) ?? 'pending',
        createdAt: toDate(x.createdAt),
        sessionId: x.sessionId as string | undefined,
      };
    })
    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
}

/** 승인/거절을 기록한다. 자리 생성 자체는 화면 쪽이 백엔드 API로 한다. */
export async function decideSeatProposal(
  proposalId: string,
  status: 'accepted' | 'declined',
  sessionId?: string,
): Promise<void> {
  await updateDoc(doc(db, 'seat_proposals', proposalId), {
    status,
    decidedAt: serverTimestamp(),
    ...(sessionId ? { sessionId } : {}),
  });
}

/**
 * 제안자를 그 자리의 첫 신청자로 올린다. 문서 id는 앱과 같은 규칙
 * (`${eventId}__${uid}`) — 본인이 앱에서 또 신청해도 중복이 안 생긴다.
 */
export async function addProposerSignup(
  eventId: string,
  uid: string,
): Promise<void> {
  let name: string | undefined;
  let region: string | undefined;
  let gender: string | undefined;
  try {
    const u = await getDoc(doc(db, 'users', uid));
    const d = u.data() ?? {};
    name = (d.displayName ?? d.legalName) as string | undefined;
    region = (d.region ?? d.city) as string | undefined;
    gender = d.gender as string | undefined;
  } catch {
    /* 프로필을 못 읽어도 신청은 올린다 */
  }
  await setDoc(
    doc(db, 'teatime_signups', `${eventId}__${uid}`),
    {
      eventId,
      uid,
      status: 'requested',
      ...(name ? { name } : {}),
      ...(region ? { region } : {}),
      ...(gender ? { gender } : {}),
      createdAt: serverTimestamp(),
    },
    { merge: true },
  );
}

/**
 * 신청 문서에는 **신청 당시** 이름·지역·성별이 박제돼 있다. 그래서 그 사람이
 * 탈퇴해도 명단에는 멀쩡히 남고, 정원이 찬 것처럼 보인다(8/10에 전시 자리에서
 * 실제로 이 일이 있었다). 탈퇴 여부는 users/{uid}.isDeleted에만 있으므로
 * 여기서 한 번 합쳐준다. 문서 자체가 사라진 uid도 탈퇴로 본다.
 *
 * uid 수만큼 읽지 않고 30개씩 documentId() in 으로 묶어 받는다.
 */
export async function getTeatimeSignups(): Promise<TeatimeSignup[]> {
  const snap = await getDocs(collection(db, 'teatime_signups'));
  const rows: TeatimeSignup[] = snap.docs.map((d) => {
    const x = d.data();
    return {
      id: d.id,
      eventId: (x.eventId as string) ?? '',
      uid: (x.uid as string) ?? '',
      name: x.name as string | undefined,
      region: x.region as string | undefined,
      gender: x.gender as string | undefined,
      status: (x.status as string) ?? 'requested',
      createdAt: toDate(x.createdAt),
      compositionPref: x.compositionPref as TeatimeSignup['compositionPref'],
      attendance: (x.attendance as TeatimeSignup['attendance']) ?? 'pending',
      attendanceAt: toDate(x.attendanceAt),
      selfCheckInAt: toDate(x.selfCheckInAt),
      selfCheckInVerified: x.selfCheckInVerified as boolean | undefined,
      selfCheckInDistanceM: x.selfCheckInDistanceM as number | undefined,
      confirmSentAt: toDate(x.confirmSentAt),
      cancelledAt: toDate(x.cancelledAt),
      cancelReason: x.cancelReason as string | undefined,
    };
  });

  const uids = [...new Set(rows.map((r) => r.uid).filter(Boolean))];
  const gone = new Set<string>();
  for (let i = 0; i < uids.length; i += 30) {
    const chunk = uids.slice(i, i + 30);
    const us = await getDocs(
      query(collection(db, 'users'), where(documentId(), 'in', chunk)),
    );
    const seen = new Set<string>();
    us.forEach((d) => {
      seen.add(d.id);
      if (d.data().isDeleted === true) gone.add(d.id);
    });
    chunk.forEach((u) => { if (!seen.has(u)) gone.add(u); });
  }

  return rows
    .map((r) => ({ ...r, withdrawn: gone.has(r.uid) }))
    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
}

/**
 * Sort options exposed to the user-management UI. Each maps directly to a
 * Firestore field on the `users` doc; both fields are written by the
 * Flutter client (see firebase_service.dart for the lastActiveAt update
 * path triggered by app foregrounding).
 */
export type UserSortKey = 'createdAt' | 'lastActiveAt';

// CRIT 1: legalName / legalBirthYear / sosContacts live in the owner-only
// users/{uid}/private/identity doc — root copies were removed by the
// deleteRoot backfill (2026-07-04) and 3.0.5 clients stop writing them
// entirely. Admins read the private doc via the isAdmin collectionGroup
// rule. Overlay it (private-preferred, root-fallback) so 실명 keeps showing
// in the users list and detail views.
async function overlayPrivatePii<T extends { id: string }>(u: T): Promise<T> {
  try {
    const snap = await getDoc(doc(db, 'users', u.id, 'private', 'identity'));
    if (!snap.exists()) return u;
    const p = snap.data();
    return {
      ...u,
      ...(p.legalName ? { legalName: p.legalName } : {}),
      ...(p.legalBirthYear ? { legalBirthYear: p.legalBirthYear } : {}),
      ...(Array.isArray(p.sosContacts) && p.sosContacts.length
        ? { sosContacts: p.sosContacts }
        : {}),
    };
  } catch {
    // Rules denial / transient error — show the root-only view rather than fail.
    return u;
  }
}

export async function getUsers(
  pageSize = 30,
  cursor?: QueryDocumentSnapshot,
  sortBy: UserSortKey = 'createdAt',
  verifiedOnly = false,
): Promise<PaginatedResult<UserProfile>> {
  // Single-field orderBy keeps the index requirement minimal — Firestore
  // builds a single-field index on every field by default, so changing
  // sort dimensions doesn't require deploying composite indexes.
  //
  // Caveat: Firestore's orderBy EXCLUDES documents missing the field.
  // - sortBy='createdAt': old hand-crafted user docs without createdAt
  //   won't appear (rare; predates sign-up timestamping).
  // - sortBy='lastActiveAt': users who've never opened the app since the
  //   lastActiveAt write path was added won't appear. This is usually
  //   the desired behavior for a "최근 활동순" view (we don't want
  //   inactive ghosts at the top), but it's worth knowing.
  // verifiedOnly는 서버 필터다(클라 필터로 걸면 페이지당 행 수가 들쭉날쭉).
  // equality + orderBy 조합이라 (identityVerified, createdAt desc)·
  // (identityVerified, lastActiveAt desc) 복합 인덱스가 필요하다 — 없으면
  // FAILED_PRECONDITION에 생성 링크가 담겨 온다.
  // 폴백 필드(identityVerificationStatus 등)만 있고 identityVerified가 없는
  // 문서는 0건임을 확인하고 이 필드 하나로 거른다(2026-08-26, 387명 전수).
  const q = query(
    collection(db, 'users'),
    ...(verifiedOnly ? [where('identityVerified', '==', true)] : []),
    orderBy(sortBy, 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  const items = snap.docs.map((d) => ({
    id: d.id,
    ...d.data(),
    createdAt: toDate(d.data().createdAt),
    updatedAt: toDate(d.data().updatedAt),
    lastActiveAt: toDate(d.data().lastActiveAt),
    blacklistedAt: toDate(d.data().blacklistedAt),
    identityVerifiedAt: toDate(d.data().identityVerifiedAt),
  })) as UserProfile[];
  return {
    // One private/identity read per row (page of ~30) — acceptable at
    // current scale; revisit with a server-side join if pages grow.
    items: await Promise.all(items.map(overlayPrivatePii)),
    lastDoc: snap.docs[snap.docs.length - 1] ?? null,
  };
}

/**
 * 공식 어드민 계정 uid — 모든 어드민 발신 대화가 이 계정으로 모인다.
 * functions/index.js getOfficialAdminUid와 같은 규칙:
 * app_config/official_account.uid 우선, 폴백은 가장 오래된 비리뷰어 관리자.
 * (app_config 읽기는 firestore.rules의 admin read 허용 필요 — 규칙 미배포로
 * 읽기가 거부되면 조용히 폴백을 탄다.)
 */
export async function getOfficialAdminUid(): Promise<string | null> {
  try {
    const cfg = await getDoc(doc(db, 'app_config', 'official_account'));
    const uid = cfg.exists() ? (cfg.data().uid as string | undefined) : undefined;
    if (uid) return uid;
  } catch {
    /* rules 미배포 등 — 폴백으로 진행 */
  }
  try {
    const snap = await getDocs(
      query(collection(db, 'users'), where('isAdmin', '==', true)),
    );
    const candidates = snap.docs
      .filter((d) => d.data().isReviewerAccount !== true)
      .sort(
        (a, b) =>
          (toDate(a.data().createdAt)?.getTime() ?? 0) -
          (toDate(b.data().createdAt)?.getTime() ?? 0),
      );
    return candidates[0]?.id ?? null;
  } catch {
    return null;
  }
}

export async function getUser(uid: string): Promise<UserProfile | null> {
  const snap = await getDoc(doc(db, 'users', uid));
  if (!snap.exists()) return null;
  return overlayPrivatePii({
    id: snap.id,
    ...snap.data(),
    createdAt: toDate(snap.data().createdAt),
    updatedAt: toDate(snap.data().updatedAt),
    lastActiveAt: toDate(snap.data().lastActiveAt),
    identityVerifiedAt: toDate(snap.data().identityVerifiedAt),
  } as UserProfile);
}

export async function updateUserStatus(uid: string, status: string) {
  await updateDoc(doc(db, 'users', uid), { accountStatus: status, updatedAt: Timestamp.now() });
}

/**
 * Append a tamper-evident audit record when an admin reveals a user's identity
 * PII (실명 등). Writes to the append-only `admin_pii_access_logs` collection —
 * Firestore rules allow create-only (no client update/delete) and require
 * viewerUid == request.auth.uid, so an operator can't forge another admin's id
 * or erase their own access. Reviewed out-of-band (Firebase console / backend).
 *
 * Best-effort: never throws to the caller — a logging hiccup must not block the
 * operator, but failures are surfaced to the console for monitoring.
 */
export async function logIdentityPiiAccess(params: {
  viewerUid: string;
  viewerEmail: string | null;
  viewerRole: string | null;
  targetUserId: string;
  fields: string[];
}): Promise<void> {
  await addDoc(collection(db, 'admin_pii_access_logs'), {
    viewerUid: params.viewerUid,
    viewerEmail: params.viewerEmail,
    viewerRole: params.viewerRole,
    targetUserId: params.targetUserId,
    fields: params.fields,
    action: 'reveal_identity',
    viewedAt: serverTimestamp(),
  });
}

/**
 * Audit an operator opening a member-only 결(moim) group room to read its
 * conversation content. Same append-only `admin_pii_access_logs` collection as
 * identity reveals — operators are not participants of these rooms, so every
 * content view is logged (who, when, which room, whose messages). Disclosed in
 * the privacy policy (안전 보호 및 서비스 품질 개선 목적, 접근 기록됨).
 *
 * Best-effort: never throws — a logging hiccup must not block the operator.
 */
export async function logMoimRoomAccess(params: {
  viewerUid: string;
  viewerEmail: string | null;
  viewerRole: string | null;
  conversationId: string;
  participantUids: string[];
}): Promise<void> {
  await addDoc(collection(db, 'admin_pii_access_logs'), {
    viewerUid: params.viewerUid,
    viewerEmail: params.viewerEmail,
    viewerRole: params.viewerRole,
    conversationId: params.conversationId,
    participantUids: params.participantUids,
    action: 'view_moim_room',
    viewedAt: serverTimestamp(),
  });
}

/**
 * 계정 차단 + 후처리(대기 웨이브 삭제, 진행 대화에 차단 표시).
 *
 * 차단 자체(1)는 실패하면 throw하지만, 후처리(2·3)는 실패해도 차단을 되돌리지
 * 않는다 — 차단이 걸린 게 더 중요하다. 다만 조용히 넘기면 관리자는 "정리까지
 * 다 됐다"고 믿게 되므로, 실패를 돌려주어 호출부가 토스트로 알린다.
 * (남은 웨이브·표시 안 된 대화는 사람이 직접 확인해야 한다.)
 */
export async function blockUser(
  uid: string,
  reason: string,
  adminUid: string,
): Promise<{ warnings: Array<{ label: string; message: string }> }> {
  const warnings: Array<{ label: string; message: string }> = [];
  // 1. Block the user account
  await updateDoc(doc(db, 'users', uid), {
    isBlacklisted: true,
    blacklistedAt: Timestamp.now(),
    blacklistReason: reason,
    blacklistedBy: adminUid,
    accountStatus: 'blocked',
    updatedAt: Timestamp.now(),
  });

  // 2. Delete pending waves (both sent and received) that haven't been accepted yet.
  //    Accepted waves already have a conversationId — leave those intact.
  try {
    const [sentSnap, receivedSnap] = await Promise.all([
      getDocs(query(collection(db, 'waves'), where('fromUserId', '==', uid))),
      getDocs(query(collection(db, 'waves'), where('toUserId',   '==', uid))),
    ]);
    const pendingWaves = [
      ...sentSnap.docs.filter((d) => !d.data().conversationId),
      ...receivedSnap.docs.filter((d) => !d.data().conversationId),
    ];
    await Promise.all(pendingWaves.map((d) => deleteDoc(d.ref)));
  } catch (e) {
    console.warn('[blockUser] wave cleanup failed:', e);
    warnings.push({
      label: '대기 중 웨이브 삭제',
      message: e instanceof Error ? e.message : String(e),
    });
  }

  // 3. Mark active conversations so the Flutter app can show "차단된 사용자" UI.
  //    We write blockedParticipants: [uid] onto each conversation — never delete
  //    conversations as they may hold moderation-relevant message history.
  try {
    const convSnap = await getDocs(
      query(collection(db, 'conversations'), where('participants', 'array-contains', uid))
    );
    await Promise.all(
      convSnap.docs.map((d) =>
        updateDoc(d.ref, { blockedParticipants: arrayUnion(uid) })
      )
    );
  } catch (e) {
    console.warn('[blockUser] conversation flag failed:', e);
    warnings.push({
      label: '진행 중 대화에 차단 표시',
      message: e instanceof Error ? e.message : String(e),
    });
  }

  return { warnings };
}

export async function unblockUser(uid: string) {
  await updateDoc(doc(db, 'users', uid), {
    isBlacklisted: false,
    blacklistedAt: null,
    blacklistReason: null,
    blacklistedBy: null,
    accountStatus: 'active',
    updatedAt: Timestamp.now(),
  });
}

export async function getCircles(
  pageSize = 24,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<Circle>> {
  const q = query(
    collection(db, 'circles'),
    orderBy('createdAt', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  return {
    items: snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      createdAt: toDate(d.data().createdAt),
      updatedAt: toDate(d.data().updatedAt),
    })) as Circle[],
    lastDoc: snap.docs[snap.docs.length - 1] ?? null,
  };
}

export async function getCircle(id: string): Promise<Circle | null> {
  const snap = await getDoc(doc(db, 'circles', id));
  if (!snap.exists()) return null;
  return {
    id: snap.id,
    ...snap.data(),
    createdAt: toDate(snap.data().createdAt),
    updatedAt: toDate(snap.data().updatedAt),
    blockedAt: toDate(snap.data().blockedAt),
  } as Circle;
}

export async function updateCircle(id: string, data: Partial<Pick<Circle, 'name' | 'description' | 'maxMembers'>>) {
  await updateDoc(doc(db, 'circles', id), { ...data, updatedAt: Timestamp.now() });
}

export async function blockCircle(id: string, reason: string, adminUid: string) {
  await updateDoc(doc(db, 'circles', id), {
    isBlocked: true,
    blockedAt: Timestamp.now(),
    blockedReason: reason,
    blockedBy: adminUid,
    status: 'blocked',
    updatedAt: Timestamp.now(),
  });
}

export async function unblockCircle(id: string) {
  await updateDoc(doc(db, 'circles', id), {
    isBlocked: false,
    blockedAt: null,
    blockedReason: null,
    blockedBy: null,
    status: 'active',
    updatedAt: Timestamp.now(),
  });
}

export async function deleteCircle(id: string) {
  // Cascade-delete subcollections BEFORE the root doc so a mid-flight
  // failure leaves something we can retry, not an orphaned subcollection
  // with no parent. Firestore doesn't natively cascade — every layer of
  // the tree has to be walked explicitly.
  //
  // Tree:
  //   circles/{id}
  //     └─ posts/{pid}
  //          └─ comments/{cid}    (leaf)
  //
  // Without this, posts from a deleted circle keep surfacing in the
  // mobile app's collectionGroup('posts') feed as "탈퇴한 회원" style
  // ghosts forever — same class of bug as orphan user posts.

  const circleRef = doc(db, 'circles', id);
  const postsSnap = await getDocs(collection(circleRef, 'posts'));

  // Delete each post's comments subcollection first (leaf level).
  // Comments per post are typically small; one .get() per post is fine.
  for (const postDoc of postsSnap.docs) {
    const commentsSnap = await getDocs(collection(postDoc.ref, 'comments'));
    if (commentsSnap.docs.length > 0) {
      // 400 per batch — Firestore caps at 500, leaving slack for retries.
      let batch = writeBatch(db);
      let count = 0;
      for (const c of commentsSnap.docs) {
        batch.delete(c.ref);
        count += 1;
        if (count >= 400) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }
      if (count > 0) await batch.commit();
    }
  }

  // Then delete the posts themselves, batched.
  if (postsSnap.docs.length > 0) {
    let batch = writeBatch(db);
    let count = 0;
    for (const p of postsSnap.docs) {
      batch.delete(p.ref);
      count += 1;
      if (count >= 400) {
        await batch.commit();
        batch = writeBatch(db);
        count = 0;
      }
    }
    if (count > 0) await batch.commit();
  }

  // Root doc last.
  await deleteDoc(circleRef);
}

export async function removeMemberFromCircle(circleId: string, userId: string) {
  await updateDoc(doc(db, 'circles', circleId), {
    members: arrayRemove(userId),
    memberCount: increment(-1),
    updatedAt: Timestamp.now(),
  });
}

export async function getUsersByIds(uids: string[]): Promise<UserProfile[]> {
  if (uids.length === 0) return [];
  const results: UserProfile[] = [];
  for (let i = 0; i < uids.length; i += 10) {
    const batch = uids.slice(i, i + 10);
    const q = query(collection(db, 'users'), where(documentId(), 'in', batch));
    const snap = await getDocs(q);
    results.push(...snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      createdAt: toDate(d.data().createdAt),
      lastActiveAt: toDate(d.data().lastActiveAt),
    })) as UserProfile[]);
  }
  return results;
}

export async function getCircleEvents(circleId: string): Promise<CircleEvent[]> {
  const q = query(
    collection(db, 'events'),
    where('circleId', '==', circleId),
    orderBy('startAt', 'desc'),
    limit(50)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    id: d.id,
    ...d.data(),
    startAt: toDate(d.data().startAt),
    endAt: toDate(d.data().endAt),
    createdAt: toDate(d.data().createdAt),
  })) as CircleEvent[];
}

export async function getReports(
  statusFilter?: string,
  pageSize = 30,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<Report>> {
  const q = query(
    collection(db, 'reports'),
    ...(statusFilter && statusFilter !== 'all' ? [where('status', '==', statusFilter)] : []),
    orderBy('createdAt', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  return {
    items: snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      createdAt: toDate(d.data().createdAt),
      resolvedAt: toDate(d.data().resolvedAt),
    })) as Report[],
    lastDoc: snap.docs[snap.docs.length - 1] ?? null,
  };
}

export async function resolveReport(reportId: string, resolution: string, adminUid: string) {
  await updateDoc(doc(db, 'reports', reportId), {
    status: 'resolved',
    resolution,
    resolvedBy: adminUid,
    resolvedAt: Timestamp.now(),
  });
}

export async function dismissReport(reportId: string, adminUid: string) {
  await updateDoc(doc(db, 'reports', reportId), {
    status: 'dismissed',
    resolvedBy: adminUid,
    resolvedAt: Timestamp.now(),
  });
}

export async function getAdminAlerts(
  pageSize = 20,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<AdminAlert>> {
  const q = query(
    collection(db, 'admin_alerts'),
    orderBy('timestamp', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  return {
    items: snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      timestamp: toDate(d.data().timestamp),
    })) as AdminAlert[],
    lastDoc: snap.docs[snap.docs.length - 1] ?? null,
  };
}

// ─── 웰빙 알림(안부 체크 신호) ──────────────────────────────────────────────
// admin_alerts에서 type=wellbeing_alert만 뽑아 대상 회원 정보를 붙인다.
//
// 알림 본문에는 일부러 이름을 안 담는다(민감정보 최소화). 그래서 푸시만으로는
// 누구인지 알 수 없고, 이 화면이 유일한 확인 경로다.
export type WellbeingAlert = {
  id: string;
  targetId: string;
  signal: string;
  createdAt: Date | null;
  resolved: boolean;
  resolvedNote?: string;
  backfilled: boolean;
  // 대상 회원 — 없으면 탈퇴했거나 문서가 사라진 것.
  name: string;
  region: string;
  lastActiveAt: Date | null;
  verified: boolean;
};

export async function getWellbeingAlerts(max = 50): Promise<WellbeingAlert[]> {
  // type + orderBy 복합 인덱스를 피한다. 웰빙 알림은 드물어서 최근 알림에서
  // 걸러도 충분하고, 인덱스를 하나 더 만들 이유가 없다.
  const snap = await getDocs(
    query(collection(db, 'admin_alerts'), orderBy('createdAt', 'desc'), limit(400)),
  );
  const rows = snap.docs
    .filter((d) => d.data().type === 'wellbeing_alert')
    .slice(0, max);

  const out: WellbeingAlert[] = [];
  for (const d of rows) {
    const x = d.data();
    const targetId = String(x.targetId ?? '');
    let name = '(알 수 없음)';
    let region = '';
    let lastActiveAt: Date | null = null;
    let verified = false;
    if (targetId) {
      try {
        const u = await getDoc(doc(db, 'users', targetId));
        if (u.exists()) {
          const y = u.data();
          name = String(y.displayName ?? y.name ?? '이름없음');
          region = String(y.region ?? y.city ?? '');
          lastActiveAt = toDate(y.lastActiveAt) ?? null;
          verified = y.identityVerified === true || y.isVerified === true;
        }
      } catch {
        /* 못 읽어도 알림 자체는 보여준다 */
      }
    }
    out.push({
      id: d.id,
      targetId,
      signal: String(x.signal ?? '알 수 없음'),
      createdAt: toDate(x.createdAt) ?? null,
      resolved: x.resolved === true,
      resolvedNote: x.resolvedNote ? String(x.resolvedNote) : undefined,
      backfilled: x.backfilled === true,
      name,
      region,
      lastActiveAt,
      verified,
    });
  }
  return out;
}

export async function resolveAlert(alertId: string, note?: string, adminUid?: string) {
  await updateDoc(doc(db, 'admin_alerts', alertId), {
    resolved: true,
    resolvedAt: Timestamp.now(),
    ...(adminUid ? { resolvedBy: adminUid } : {}),
    ...(note?.trim() ? { resolvedNote: note.trim() } : {}),
  });
}

export async function deleteAlert(alertId: string) {
  await deleteDoc(doc(db, 'admin_alerts', alertId));
}

// ─── Sync Failures (DLQ from firestore_sync.py retries) ─────────────────────

export interface SyncFailureRecord {
  id: string;
  user_id: string;
  error: string;
  doc_data?: Record<string, unknown>;
  failed_at: Date | undefined;
}

export async function getSyncFailures(
  pageSize = 30,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<SyncFailureRecord>> {
  const q = query(
    collection(db, 'sync_failures'),
    orderBy('failed_at', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  return {
    items: snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        user_id: (data.user_id as string) ?? '',
        error: (data.error as string) ?? '',
        doc_data: data.doc_data as Record<string, unknown> | undefined,
        failed_at: toDate(data.failed_at),
      };
    }),
    lastDoc: snap.docs[snap.docs.length - 1] ?? null,
  };
}

export async function dismissSyncFailure(id: string) {
  await deleteDoc(doc(db, 'sync_failures', id));
}

// ─── District Density (written hourly by /operations/district-density) ──────

export interface DistrictDensityRecord {
  id: string;
  city: string;
  district: string | null;
  user_count: number;
  circle_count: number;
  event_count_30d: number;
  aggregated_at: Date | undefined;
}

export async function getDistrictDensity(): Promise<DistrictDensityRecord[]> {
  const snap = await getDocs(
    query(collection(db, 'district_density'), limit(500)),
  );
  return snap.docs
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        city: (data.city as string) ?? '',
        district: (data.district as string | null) ?? null,
        user_count: (data.user_count as number) ?? 0,
        circle_count: (data.circle_count as number) ?? 0,
        event_count_30d: (data.event_count_30d as number) ?? 0,
        aggregated_at: toDate(data.aggregated_at),
      };
    })
    // Sort by user_count desc so cold-start deserts show at the bottom
    .sort((a, b) => b.user_count - a.user_count);
}

export async function getSuspiciousMessages(
  pageSize = 30,
  // 'message' | 'circle' | 'profile_image' | 'client_filter' …
  // 배열을 주면 여러 소스를 한 번에 본다(같은 복합 인덱스로 동작).
  source?: string | string[],
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<SuspiciousMessage>> {
  const sourceFilter = Array.isArray(source)
    ? [where('source', 'in', source)]
    : source
      ? [where('source', '==', source)]
      : [];
  const q = query(
    collection(db, 'suspicious_messages'),
    ...sourceFilter,
    orderBy('timestamp', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  return {
    items: snap.docs.map((d) => {
      const x = d.data();
      return {
        ...x,
        id: d.id,
        // 본문 필드 이름이 쓰는 쪽마다 다르다 — 서버(analyzeMessage)는 content,
        // 앱의 클라 필터(recordClientDecision)는 message. 맞춰 읽지 않으면
        // 클라가 막은 건이 본문 없이 빈 줄로 뜬다(2026-08-01 확인).
        content: x.content ?? x.message ?? '',
        timestamp: toDate(x.timestamp),
      };
    }) as SuspiciousMessage[],
    lastDoc: snap.docs[snap.docs.length - 1] ?? null,
  };
}

// ─── 안전 센터 통합 집계 ──────────────────────────────────────────────────────
// 신뢰·안전의 4개 표면을 한 번에: 처리 필요한 큐(신고 pending·알림 unresolved)의
// 건수+상위, 최근 활동 로그(의심 메시지·보안 이벤트). /dashboard/safety 랜딩용.
export interface SafetyOverview {
  pendingReports: number;
  unresolvedAlerts: number;
  topReports: Report[];
  topAlerts: AdminAlert[];
  recentMessages: SuspiciousMessage[];
  recentSecurity: {
    id: string;
    action: string;
    userId?: string;
    reason?: string;
    createdAt?: Date;
  }[];
}

export async function getSafetyOverview(): Promise<SafetyOverview> {
  const [pendingReports, unresolvedAlerts, reportsRes, alertsRes, msgsRes, secItems] =
    await Promise.all([
      safeCount(
        query(collection(db, 'reports'), where('status', '==', 'pending')),
        'pending reports',
      ),
      safeCount(
        query(collection(db, 'admin_alerts'), where('resolved', '==', false)),
        'unresolved alerts',
      ),
      getReports('pending', 5),
      getAdminAlerts(5),
      getSuspiciousMessages(5),
      (async () => {
        // 고위험 보안 이벤트(계정 잠금 L3·그림자 차단 L2)만 최근순 5건.
        // action+orderBy 복합 인덱스를 피하려 최근 25건에서 클라이언트 필터.
        try {
          const snap = await getDocs(
            query(
              collection(db, 'interaction_logs'),
              orderBy('created_at', 'desc'),
              limit(25),
            ),
          );
          return snap.docs
            .map((d) => {
              const r = d.data() as Record<string, unknown>;
              const ts = (r.created_at ?? r.createdAt) as
                | { toDate?: () => Date }
                | undefined;
              return {
                id: d.id,
                action: String(r.action ?? ''),
                userId: (r.user_id as string) ?? (r.userId as string) ?? undefined,
                reason: (r.reason as string) ?? undefined,
                createdAt: ts?.toDate?.() ?? undefined,
              };
            })
            .filter((e) => e.action === 'account_lock' || e.action === 'shadow_ban')
            .slice(0, 5);
        } catch {
          return [];
        }
      })(),
    ]);

  return {
    pendingReports,
    unresolvedAlerts,
    topReports: reportsRes.items,
    topAlerts: alertsRes.items.filter((a) => !a.resolved).slice(0, 5),
    recentMessages: msgsRes.items,
    recentSecurity: secItems,
  };
}

export function subscribeToAlerts(
  callback: (alerts: AdminAlert[]) => void
): () => void {
  const q = query(
    collection(db, 'admin_alerts'),
    where('resolved', '==', false),
    orderBy('timestamp', 'desc'),
    limit(20)
  );
  return onSnapshot(q, (snap: QuerySnapshot<DocumentData>) => {
    const alerts = snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      timestamp: toDate(d.data().timestamp),
    })) as AdminAlert[];
    callback(alerts);
  });
}

// ─── Announcements ────────────────────────────────────────────────────────────

function toAnnouncement(id: string, data: DocumentData): Announcement {
  return {
    id,
    title: data.title ?? '',
    body: data.body ?? '',
    type: (data.type ?? 'info') as AnnouncementType,
    isActive: data.isActive ?? false,
    isPinned: data.isPinned ?? false,
    ctaText: data.ctaText ?? undefined,
    ctaRoute: data.ctaRoute ?? undefined,
    createdBy: data.createdBy ?? '',
    createdAt: toDate(data.createdAt) ?? new Date(),
    expiresAt: toDate(data.expiresAt) ?? undefined,
  };
}

export async function getAnnouncements(): Promise<Announcement[]> {
  const snap = await getDocs(
    query(collection(db, 'announcements'), orderBy('createdAt', 'desc'))
  );
  return snap.docs.map((d) => toAnnouncement(d.id, d.data()));
}

export async function createAnnouncement(
  data: Omit<Announcement, 'id' | 'createdAt'>,
  adminEmail: string
): Promise<string> {
  const ref = await addDoc(collection(db, 'announcements'), {
    title: data.title,
    body: data.body,
    type: data.type,
    isActive: data.isActive,
    isPinned: data.isPinned,
    createdBy: adminEmail,
    createdAt: Timestamp.now(),
    ...(data.ctaText ? { ctaText: data.ctaText } : {}),
    ...(data.ctaRoute ? { ctaRoute: data.ctaRoute } : {}),
    ...(data.expiresAt ? { expiresAt: Timestamp.fromDate(data.expiresAt) } : {}),
  });
  return ref.id;
}

export async function updateAnnouncement(
  id: string,
  updates: Partial<Omit<Announcement, 'id' | 'createdAt' | 'createdBy'>>
): Promise<void> {
  const payload: Record<string, unknown> = { ...updates };
  if (updates.expiresAt !== undefined) {
    payload.expiresAt = updates.expiresAt
      ? Timestamp.fromDate(updates.expiresAt)
      : null;
  }
  await updateDoc(doc(db, 'announcements', id), payload);
}

export async function deleteAnnouncement(id: string): Promise<void> {
  await deleteDoc(doc(db, 'announcements', id));
}

export async function toggleAnnouncementActive(
  id: string,
  isActive: boolean
): Promise<void> {
  await updateDoc(doc(db, 'announcements', id), { isActive });
}

// ─── Dashboard Stats ──────────────────────────────────────────────────────────

/**
 * 카운트 집계. 실패해도 0을 돌려 페이지를 죽이지 않되, [sink]에 실패를 담아
 * 화면(StatWarnings)까지 올린다 — 0과 "못 셌음"이 구분되어야 한다.
 */
async function safeCount(
  q: Parameters<typeof getCountFromServer>[0],
  label: string,
  sink?: Array<{ label: string; message: string }>,
): Promise<number> {
  try {
    const snap = await getCountFromServer(q);
    return snap.data().count;
  } catch (e) {
    console.warn(`[getDashboardStats] count failed for "${label}":`, e);
    sink?.push({ label, message: e instanceof Error ? e.message : String(e) });
    return 0;
  }
}

export async function getDashboardStats(): Promise<DashboardStats> {
  // 실패한 카운트를 모아 대시보드 상단에 띄운다(조용한 0 방지).
  const warnings: DashboardStats['warnings'] = [];
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  // Core user list — always needed for active/blocked split
  const usersSnap = await getDocs(collection(db, 'users'));
  const users = usersSnap.docs.map((d) => d.data());

  // 신규 가입은 탈퇴 묘비(isDeleted)를 빼고 센다. 묘비에는 가입일이 탈퇴
  // 시각으로 찍힌 것이 스무 건쯤 있었고(2026-11-12 확인), createdAt만 보는
  // 카운트 쿼리는 그걸 "이번 주 가입"으로 셌다 — 탈퇴가 가입으로 보였다.
  // 어차피 위에서 users 전체를 읽었으니 여기서 거른다(쿼리 추가 없음).
  const countNewSince = (since: Date) =>
    users.filter((u) => {
      if (u.isDeleted === true) return false;
      const t = (u.createdAt as Timestamp | undefined)?.toMillis?.();
      return typeof t === 'number' && t >= since.getTime();
    }).length;
  const newUsersThisWeek = countNewSince(sevenDaysAgo);
  const newUsersThisMonth = countNewSince(thirtyDaysAgo);

  // All remaining counts run in parallel; each fails gracefully to 0
  const [
    totalCircles,
    pendingReports,
    unresolvedAlerts,
    activeUsersThisWeek,
    totalWaves,
    totalConversations,
    pendingDeleteRequests,
  ] = await Promise.all([
    safeCount(collection(db, 'circles'), 'circles', warnings),
    safeCount(query(collection(db, 'reports'), where('status', '==', 'pending')), 'pending reports', warnings),
    safeCount(query(collection(db, 'admin_alerts'), where('resolved', '==', false)), 'unresolved alerts', warnings),
    safeCount(query(collection(db, 'users'), where('lastActiveAt', '>=', Timestamp.fromDate(sevenDaysAgo))), 'active users 7d', warnings),
    safeCount(collection(db, 'waves'), 'waves', warnings),
    safeCount(collection(db, 'conversations'), 'conversations', warnings),
    safeCount(query(collection(db, 'delete_requests'), where('status', '==', 'pending')), 'pending delete requests', warnings),
  ]);

  return {
    totalUsers: users.length,
    activeUsers: users.filter((u) => u.accountStatus === 'active' || !u.accountStatus).length,
    blockedUsers: users.filter((u) => u.isBlacklisted || u.accountStatus === 'blocked').length,
    pendingReports,
    unresolvedAlerts,
    totalCircles,
    newUsersThisWeek,
    newUsersThisMonth,
    activeUsersThisWeek,
    totalWaves,
    totalConversations,
    pendingDeleteRequests,
    warnings,
  };
}

// ─── User Activity ─────────────────────────────────────────────────────────────

export async function getUserActivity(uid: string): Promise<UserActivity> {
  // ── Exact server-side counts (no document transfer, no cap) ──────────────
  const [
    wavesSentCount,
    wavesReceivedCount,
    conversationsCount,
    blockedConversationsCount,
  ] = await Promise.all([
    getCountFromServer(query(collection(db, 'waves'), where('fromUserId', '==', uid))),
    getCountFromServer(query(collection(db, 'waves'), where('toUserId',   '==', uid))),
    getCountFromServer(query(collection(db, 'conversations'), where('participants',        'array-contains', uid))),
    getCountFromServer(query(collection(db, 'conversations'), where('blockedParticipants', 'array-contains', uid))),
  ]);

  // ── getDocs only for data that needs field inspection ────────────────────
  // Circles: need names → getDocs (circles per user are naturally small)
  // Pending waves: need to check absence of conversationId on each doc.
  //   Firestore cannot query "field does not exist", so we fetch only the
  //   minimal projection needed. Real-world pending wave counts are small
  //   (users rarely have hundreds of unaccepted waves), so limit(500) is safe
  //   and far above any realistic ceiling for pending-only waves.
  const [circlesSnap, pendingSentSnap, pendingReceivedSnap] = await Promise.all([
    getDocs(query(collection(db, 'circles'), where('members', 'array-contains', uid))),
    getDocs(query(collection(db, 'waves'), where('fromUserId', '==', uid), limit(500))),
    getDocs(query(collection(db, 'waves'), where('toUserId',   '==', uid), limit(500))),
  ]);

  const pendingWavesSent     = pendingSentSnap.docs.filter((d) => !d.data().conversationId).length;
  const pendingWavesReceived = pendingReceivedSnap.docs.filter((d) => !d.data().conversationId).length;

  return {
    circlesJoined: circlesSnap.size,
    circleNames: circlesSnap.docs
      .map((d) => (d.data().name as string) ?? '')
      .filter(Boolean),
    wavesSent:           wavesSentCount.data().count,
    wavesReceived:       wavesReceivedCount.data().count,
    pendingWavesSent,
    pendingWavesReceived,
    conversationsCount:  conversationsCount.data().count,
    blockedConversations: blockedConversationsCount.data().count,
  };
}

// ─── 결큐 per-user progress ──────────────────────────────────────────────────

export interface UserGyeolQAnswer {
  questionId: number;
  selectedOptionId: string;
  answeredAt: string | null; // ISO string as stored by the app
  tags: string[];
}

export interface UserGyeolQ {
  total: number;
  gatePassed: boolean;   // 3+ answers → 결큐 게이트 통과
  moimEligible: boolean; // 7+ answers → 자동 결모임 후보 자격
  lastAnsweredAt: string | null;
  answers: UserGyeolQAnswer[]; // newest first
  allTags: string[];
}

export async function getUserGyeolQ(uid: string): Promise<UserGyeolQ> {
  const snap = await getDocs(collection(db, 'users', uid, 'dailyQuestions'));
  const answers: UserGyeolQAnswer[] = snap.docs.map((d) => {
    const data = d.data();
    return {
      questionId: Number(data.questionId ?? d.id),
      selectedOptionId: String(data.selectedOptionId ?? ''),
      answeredAt: typeof data.answeredAt === 'string' ? data.answeredAt : null,
      tags: Array.isArray(data.tags) ? (data.tags as string[]) : [],
    };
  });
  answers.sort((a, b) => (b.answeredAt ?? '').localeCompare(a.answeredAt ?? ''));
  const tagSet = new Set<string>();
  answers.forEach((a) => a.tags.forEach((t) => tagSet.add(t)));
  return {
    total: answers.length,
    gatePassed: answers.length >= 3,
    moimEligible: answers.length >= 7,
    lastAnsweredAt: answers[0]?.answeredAt ?? null,
    answers,
    allTags: [...tagSet],
  };
}

// ─── Waves ────────────────────────────────────────────────────────────────────

export async function getWaves(
  pageSize = 30,
  statusFilter?: 'pending' | 'accepted' | 'declined',
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<Wave>> {
  const constraints = [
    ...(statusFilter ? [where('status', '==', statusFilter)] : []),
    orderBy('sentAt', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  ];
  const q = query(collection(db, 'waves'), ...constraints);
  const snap = await getDocs(q);
  const items: Wave[] = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      fromUserId: data.fromUserId,
      toUserId: data.toUserId,
      message: data.message ?? undefined,
      status: data.status ?? 'pending',
      isRead: data.isRead ?? false,
      isResponded: data.isResponded ?? false,
      sentAt: data.sentAt?.toDate?.() ?? undefined,
      respondedAt: data.respondedAt?.toDate?.() ?? undefined,
      response: data.response ?? undefined,
      conversationId: data.conversationId ?? undefined,
    } as Wave;
  });
  return { items, lastDoc: snap.docs[snap.docs.length - 1] ?? null };
}

// ─── Conversations ─────────────────────────────────────────────────────────────

export async function getConversations(
  pageSize = 30,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<Conversation>> {
  const q = query(
    collection(db, 'conversations'),
    orderBy('lastMessageAt', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  const items: Conversation[] = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      participants: data.participants ?? [],
      lastMessage: data.lastMessage ?? undefined,
      lastMessageAt: data.lastMessageAt?.toDate?.() ?? undefined,
      createdAt: data.createdAt?.toDate?.() ?? undefined,
      conversationType: data.conversationType ?? 'direct',
      isActive: data.isActive ?? true,
      blockedParticipants: data.blockedParticipants ?? [],
    } as Conversation;
  });
  return { items, lastDoc: snap.docs[snap.docs.length - 1] ?? null };
}

// ─── Delete Requests ──────────────────────────────────────────────────────────

export async function submitDeleteRequest(data: {
  name: string;
  contactInfo: string;
  reason?: string;
}): Promise<void> {
  await addDoc(collection(db, 'delete_requests'), {
    name: data.name,
    contactInfo: data.contactInfo,
    reason: data.reason ?? '',
    status: 'pending',
    requestedAt: Timestamp.now(),
  });
}

export async function getDeleteRequests(
  statusFilter?: DeleteRequestStatus,
  pageSize = 30,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<DeleteRequest>> {
  const constraints = [
    ...(statusFilter ? [where('status', '==', statusFilter)] : []),
    orderBy('requestedAt', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  ];
  const q = query(collection(db, 'delete_requests'), ...constraints);
  const snap = await getDocs(q);
  const items: DeleteRequest[] = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: data.name,
      contactInfo: data.contactInfo,
      reason: data.reason ?? undefined,
      status: data.status ?? 'pending',
      requestedAt: data.requestedAt?.toDate?.() ?? undefined,
      processedAt: data.processedAt?.toDate?.() ?? undefined,
      processedBy: data.processedBy ?? undefined,
      note: data.note ?? undefined,
    } as DeleteRequest;
  });
  return { items, lastDoc: snap.docs[snap.docs.length - 1] ?? null };
}

export async function resolveDeleteRequest(
  id: string,
  status: 'completed' | 'cancelled',
  processedBy: string,
  note?: string,
): Promise<void> {
  await updateDoc(doc(db, 'delete_requests', id), {
    status,
    processedAt: Timestamp.now(),
    processedBy,
    ...(note ? { note } : {}),
  });
}

// ─── Support Inquiries ────────────────────────────────────────────────────────

export async function getSupportInquiries(
  statusFilter?: SupportInquiryStatus,
  pageSize = 30,
  cursor?: QueryDocumentSnapshot,
): Promise<PaginatedResult<SupportInquiry>> {
  const constraints = [
    ...(statusFilter ? [where('status', '==', statusFilter)] : []),
    orderBy('submittedAt', 'desc'),
    ...(cursor ? [startAfter(cursor)] : []),
    limit(pageSize),
  ];
  const q = query(collection(db, 'support_inquiries'), ...constraints);
  const snap = await getDocs(q);
  const items: SupportInquiry[] = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: data.name ?? '',
      contact: data.contact ?? data.email ?? '',
      category: data.category ?? undefined,
      message: data.message ?? '',
      status: data.status ?? 'pending',
      submittedAt: data.submittedAt?.toDate?.() ?? undefined,
      resolvedAt: data.resolvedAt?.toDate?.() ?? undefined,
      resolvedBy: data.resolvedBy ?? undefined,
      note: data.note ?? undefined,
      userId: data.userId ?? undefined,
    } as SupportInquiry;
  });
  return { items, lastDoc: snap.docs[snap.docs.length - 1] ?? null };
}

export async function resolveSupportInquiry(
  id: string,
  status: 'in_progress' | 'resolved',
  resolvedBy: string,
  note?: string,
): Promise<void> {
  await updateDoc(doc(db, 'support_inquiries', id), {
    status,
    ...(status === 'resolved' ? { resolvedAt: Timestamp.now(), resolvedBy } : {}),
    ...(note ? { note } : {}),
  });
}

// ─── Matching Monitoring Dashboard ──────────────────────────────────────────
// Stats for the /dashboard/matching page added 2026-05-15.
// Surfaces the entire wave-funnel (matched → wave sent → accepted →
// conversation) plus per-user activity so we can see whether free + Plus
// users are actually engaging with matching, not just receiving 200 OK
// responses from the backend.

export interface MatchingStats {
  // Wave funnel
  totalWaves: number;
  pendingWaves: number;
  acceptedWaves: number;
  declinedWaves: number;
  // Derived
  acceptanceRate: number;          // accepted / (accepted + declined)
  responseRate: number;            // (accepted + declined) / totalWaves
  conversationStartRate: number;   // conversations / acceptedWaves
  // Conversation
  totalConversations: number;
  conversationsLast7d: number;
  // Wave throughput
  wavesLast24h: number;
  wavesLast7d: number;
  // Top active senders (anonymized — first 8 chars of UID)
  topSenders: Array<{ uidPrefix: string; count: number }>;
  topReceivers: Array<{ uidPrefix: string; count: number }>;
  // Match candidate coverage — % of users that have an embedding (= eligible
  // to appear in someone's match list)
  usersWithEmbedding: number;
  totalUsers: number;
}

/**
 * Compute wave-funnel + conversation stats. Pulls waves and conversations
 * collections directly (no aggregate-only counts — we need to bucket by
 * status). For ~10K waves this is fine; above that, push these into BigQuery
 * scheduled views and cache the result.
 */
export async function getMatchingStats(): Promise<MatchingStats> {
  const now = new Date();
  const oneDayAgo = Timestamp.fromDate(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const sevenDaysAgo = Timestamp.fromDate(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000));

  // Pull waves once; bucket client-side. status counts + funnel + top
  // senders/receivers all derive from this single read.
  const wavesSnap = await getDocs(collection(db, 'waves'));
  let totalWaves = 0;
  let pending = 0;
  let accepted = 0;
  let declined = 0;
  let wavesLast24h = 0;
  let wavesLast7d = 0;
  const senderCount = new Map<string, number>();
  const receiverCount = new Map<string, number>();

  for (const d of wavesSnap.docs) {
    const w = d.data();
    totalWaves++;
    const status = (w.status as string | undefined) ?? 'pending';
    if (status === 'pending') pending++;
    else if (status === 'accepted') accepted++;
    else if (status === 'declined') declined++;

    const sent = w.sentAt as Timestamp | undefined;
    if (sent) {
      if (sent.toMillis() >= oneDayAgo.toMillis()) wavesLast24h++;
      if (sent.toMillis() >= sevenDaysAgo.toMillis()) wavesLast7d++;
    }

    const from = (w.fromUserId as string | undefined) ?? '';
    const to = (w.toUserId as string | undefined) ?? '';
    if (from) senderCount.set(from, (senderCount.get(from) ?? 0) + 1);
    if (to) receiverCount.set(to, (receiverCount.get(to) ?? 0) + 1);
  }

  // Conversations
  const [totalConvosCount, convosLast7dCount] = await Promise.all([
    safeCount(collection(db, 'conversations'), 'conversations'),
    safeCount(
      query(
        collection(db, 'conversations'),
        where('createdAt', '>=', sevenDaysAgo),
      ),
      'conversations_7d',
    ),
  ]);

  // Embedding coverage — how many users could realistically appear in match
  // results today (their tag/profile has been processed by the Cloud Function
  // and synced to backend pgvector).
  const usersSnap = await getDocs(collection(db, 'users'));
  let usersWithEmbedding = 0;
  for (const d of usersSnap.docs) {
    const data = d.data();
    if (Array.isArray(data.embedding) && data.embedding.length > 0) {
      usersWithEmbedding++;
    }
  }

  // Derived ratios — guard against divide-by-zero so empty datasets show 0,
  // not NaN.
  const acceptanceDenom = accepted + declined;
  const acceptanceRate =
    acceptanceDenom > 0 ? Math.round((accepted / acceptanceDenom) * 100) : 0;
  const responseRate =
    totalWaves > 0 ? Math.round((acceptanceDenom / totalWaves) * 100) : 0;
  const conversationStartRate =
    accepted > 0 ? Math.round((totalConvosCount / accepted) * 100) : 0;

  // Anonymize top sender/receiver UIDs — admin doesn't need to see who, just
  // the distribution shape (concentrated few power users vs even spread).
  const topSenders = Array.from(senderCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([uid, count]) => ({ uidPrefix: uid.slice(0, 8), count }));
  const topReceivers = Array.from(receiverCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([uid, count]) => ({ uidPrefix: uid.slice(0, 8), count }));

  return {
    totalWaves,
    pendingWaves: pending,
    acceptedWaves: accepted,
    declinedWaves: declined,
    acceptanceRate,
    responseRate,
    conversationStartRate,
    totalConversations: totalConvosCount,
    conversationsLast7d: convosLast7dCount,
    wavesLast24h,
    wavesLast7d,
    topSenders,
    topReceivers,
    usersWithEmbedding,
    totalUsers: usersSnap.size,
  };
}

// ─── Data Collection Dashboard ───────────────────────────────────────────────
// Stats for the /dashboard/data-collection page added 2026-05-13.
// Reads Firestore aggregates only (no Postgres) and is intentionally cheap to
// call — uses getCountFromServer for top-level counts so the page can refresh
// without pulling thousands of docs.

export interface DataCollectionStats {
  // High-level
  totalUsers: number;
  usersCompletedProfile: number;    // 온보딩 'completed' — NICE + displayName + (city|interests). 참여율 분모.
  usersWithTags: number;            // users.dailyQuestionTags non-empty
  usersWithEmbedding: number;       // users.embedding non-empty
  usersAtDailyCap: number;          // users that hit today's 8 answers
  // Daily Question
  totalDailyAnswers: number;        // collectionGroup('dailyQuestions') count
  todaysDailyAnswers: number;       // dailyAnswerCountDate == today
  avgAnswersPerUser: number;
  // Mini Pulse
  totalMiniPulseResponses: number;  // collectionGroup('mini_pulses') count
  miniPulsesWithLonelyHigh: number; // tags contains lonely_high
  // Tag distribution (top 15)
  topTags: Array<{ tag: string; count: number }>;
  // Daily Question category distribution
  categoryCounts: Record<string, number>;
  // ── 결큐 인사이트 (2026-07-10 추가) ──
  // 답변 깊이 — 결 게이트(3답)·결모임 자격(7답) 기준선이 제품 임계값과 일치
  gateEligible: number;             // 답변 ≥ 3 사용자 (결 게이트 통과)
  moimEligible: number;             // 답변 ≥ 7 사용자 (결모임 조립 자격)
  depthBuckets: Array<{ label: string; count: number }>;
  // 최근 14일 일별 답변 수 (오래된 날 → 오늘 순)
  dailyTrend: Array<{ date: string; count: number }>;
  // 질문별 응답 분포 — 답변 수 상위 질문의 선택지 쏠림 확인용
  questionStats: Array<{ id: string; total: number; options: Record<string, number> }>;
  // 부분 실패 목록. 집계 하나가 죽어도 페이지 전체를 죽이지는 않지만, 조용히
  // 0을 보여주면 안 된다 — 화면 상단에 그대로 띄운다.
  //
  // ⚠️ 2026-06~07: users/*/analytics_milestones 룰 누락으로 가입경로 집계가
  // permission-denied였는데, 이 자리가 console.warn뿐이라 6주간 "응답 0명"으로만
  // 보였다(245명분 유실). 새 집계를 추가할 때도 반드시 warnings에 담을 것.
  warnings: Array<{ label: string; message: string }>;
  // 온보딩 "어디서 알게 되셨어요?" 응답 집계 (users/*/analytics_milestones)
  acquisitionChannels: Array<{ channel: string; count: number }>;
  acquisitionAnswered: number;      // 응답한 사용자 수 (스킵 제외)
  // 날짜(KST)별 가입 경로. 누적 총계만으로는 "광고를 켠 뒤 달라졌나"를 못 본다 —
  // 유튜브 광고를 시작한 날 유튜브가 0에서 올라오는지를 이 표에서 읽는다.
  // `none`은 가입은 했는데 경로를 안 고른 사람(선택 단계라 스킵 가능).
  acquisitionByDay: Array<{
    day: string;
    total: number;
    channels: Record<string, number>;
  }>;
  // 원격 문항 뱅크 런타임 상태 — 하드코딩 대신 실제 gyeolQuestionBank 컬렉션에서
  // 읽는다. 문서가 있으면 앱이 번들 위에 오버레이 적용 중(활성).
  remoteQuestionBank: { total: number; retired: number };
}

/**
 * Compute Firestore-side data-collection metrics. Heavy on reads — should be
 * called sparingly (typical: once per admin page view). For production scale,
 * back this with BigQuery aggregations and cache; for now Firestore direct is
 * accurate and fast enough for the first ~10k users.
 */
export async function getDataCollectionStats(): Promise<DataCollectionStats> {
  // 집계별 부분 실패를 모아 화면까지 올린다. console.warn만 남기면 permission-
  // denied나 인덱스 누락이 "0명"과 구분되지 않는다(2026-06 가입경로 사고).
  const warnings: DataCollectionStats['warnings'] = [];
  const noteFailure = (label: string, e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    console.warn(`[data-collection] ${label} failed:`, e);
    warnings.push({ label, message });
  };

  // 1) Pull all user docs once. We need to inspect dailyQuestionTags arrays,
  //    which getCountFromServer can't filter on, so a single bulk read is
  //    actually cheaper than several aggregate queries with limits.
  const usersSnap = await getDocs(collection(db, 'users'));
  const todayKey = (() => {
    const d = new Date();
    const y = d.getFullYear().toString().padStart(4, '0');
    const m = (d.getMonth() + 1).toString().padStart(2, '0');
    const day = d.getDate().toString().padStart(2, '0');
    return `${y}-${m}-${day}`;
  })();

  const tagCounter = new Map<string, number>();
  let usersCompletedProfile = 0;
  let usersWithTags = 0;
  let usersWithEmbedding = 0;
  let usersAtDailyCap = 0;
  let todaysDailyAnswers = 0;

  for (const d of usersSnap.docs) {
    const data = d.data();
    // 프로필 셋업 완료 = 온보딩 'completed' 단계 (참여율 등 engagement 지표의
    // 올바른 분모 — 가입만 하고 온보딩 안 끝낸 사람을 분모에서 제외).
    if (classifyOnboardingStage(data as UserProfile) === 'completed') usersCompletedProfile++;
    const tags = (data.dailyQuestionTags as unknown[] | undefined)?.filter(
      (x): x is string => typeof x === 'string',
    ) ?? [];
    if (tags.length > 0) usersWithTags++;
    for (const t of tags) tagCounter.set(t, (tagCounter.get(t) ?? 0) + 1);
    if (Array.isArray(data.embedding) && data.embedding.length > 0) {
      usersWithEmbedding++;
    }
    if (
      typeof data.dailyAnswerCountDate === 'string' &&
      data.dailyAnswerCountDate === todayKey &&
      typeof data.dailyAnswerCount === 'number'
    ) {
      todaysDailyAnswers += data.dailyAnswerCount;
      if (data.dailyAnswerCount >= 8) usersAtDailyCap++;
    }
  }

  // 2) 결큐 답변 전체를 collectionGroup으로 한 번에 읽는다. 카운트만 뽑던
  //    이전 방식과 달리 문서를 다 가져오는 이유: 일별 추이·답변 깊이·질문별
  //    선택지 분포가 전부 개별 답변에서만 나온다. 문서가 작아(4필드) 수천
  //    건까지는 한 페이지 로드로 충분. (규칙: {path=**}/dailyQuestions admin
  //    read — 2026-07-10 추가. 그 전엔 permission-denied로 조용히 0이었다.)
  let totalDailyAnswers = 0;
  const perUserAnswers = new Map<string, number>();
  const trendCounter = new Map<string, number>();
  const questionCounter = new Map<string, { total: number; options: Record<string, number> }>();
  try {
    const cg = collectionGroup(db, 'dailyQuestions');
    const snap = await getDocs(cg);
    for (const d of snap.docs) {
      // 경로: users/{uid}/dailyQuestions/{qid} — 루트 /dailyQuestions(질문
      // 정의) 문서도 같은 collectionGroup에 걸리므로 depth로 걸러낸다.
      const segs = d.ref.path.split('/');
      if (segs.length !== 4 || segs[0] !== 'users') continue;
      totalDailyAnswers++;
      const uid = segs[1];
      perUserAnswers.set(uid, (perUserAnswers.get(uid) ?? 0) + 1);
      const data = d.data();
      const answeredAt = typeof data.answeredAt === 'string' ? data.answeredAt.slice(0, 10) : null;
      if (answeredAt) trendCounter.set(answeredAt, (trendCounter.get(answeredAt) ?? 0) + 1);
      const qid = String(data.questionId ?? d.id);
      const opt = typeof data.selectedOptionId === 'string' ? data.selectedOptionId : '?';
      const q = questionCounter.get(qid) ?? { total: 0, options: {} };
      q.total++;
      q.options[opt] = (q.options[opt] ?? 0) + 1;
      questionCounter.set(qid, q);
    }
  } catch (e) {
    noteFailure('결큐 답변 집계', e);
  }

  // 답변 깊이 버킷 — 제품 임계값(게이트 3 / 결모임 7)에 맞춘 경계
  let gateEligible = 0;
  let moimEligible = 0;
  const bucketDefs: Array<{ label: string; min: number; max: number }> = [
    { label: '1~2', min: 1, max: 2 },
    { label: '3~6 (게이트 통과)', min: 3, max: 6 },
    { label: '7~19 (결모임 자격)', min: 7, max: 19 },
    { label: '20+', min: 20, max: Infinity },
  ];
  const bucketCounts = bucketDefs.map(() => 0);
  for (const n of perUserAnswers.values()) {
    if (n >= 3) gateEligible++;
    if (n >= 7) moimEligible++;
    const i = bucketDefs.findIndex((b) => n >= b.min && n <= b.max);
    if (i >= 0) bucketCounts[i]++;
  }
  const answeredUsers = perUserAnswers.size;
  const depthBuckets = [
    { label: '0 (미참여)', count: Math.max(0, usersSnap.size - answeredUsers) },
    ...bucketDefs.map((b, i) => ({ label: b.label, count: bucketCounts[i] })),
  ];

  // 최근 14일 추이 (빈 날은 0으로 채움)
  const dailyTrend: Array<{ date: string; count: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    dailyTrend.push({ date: key, count: trendCounter.get(key) ?? 0 });
  }

  // 질문별 응답 분포 — 답변 수 상위 20개
  const questionStats = Array.from(questionCounter.entries())
    .map(([id, v]) => ({ id, total: v.total, options: v.options }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 20);

  // 3-b) 온보딩 가입 경로 — users/*/analytics_milestones/milestones 의
  //      acquisition_channel. 스킵한 사용자는 문서가 없거나 필드가 없다.
  const acqCounter = new Map<string, number>();
  let acquisitionAnswered = 0;
  // uid → 가입 경로. 아래에서 가입일과 이어 붙인다.
  const acqByUid = new Map<string, string>();
  try {
    const cg = collectionGroup(db, 'analytics_milestones');
    const snap = await getDocs(cg);
    for (const d of snap.docs) {
      const ch = d.data().acquisition_channel;
      if (typeof ch === 'string' && ch.trim()) {
        acquisitionAnswered++;
        acqCounter.set(ch, (acqCounter.get(ch) ?? 0) + 1);
        // 문서 경로가 users/{uid}/analytics_milestones/milestones 라
        // 조부모가 곧 uid다.
        const uid = d.ref.parent.parent?.id;
        if (uid) acqByUid.set(uid, ch.trim());
      }
    }
  } catch (e) {
    noteFailure('가입 경로 집계', e);
  }
  const acquisitionChannels = Array.from(acqCounter.entries())
    .map(([channel, count]) => ({ channel, count }))
    .sort((a, b) => b.count - a.count);

  // 날짜별 가입 경로 — 위에서 이미 읽어둔 usersSnap의 createdAt과 이어 붙인다.
  // 추가 읽기가 없다. 최근 21일만 남긴다(그 앞은 광고 판단에 쓸 일이 없다).
  const acquisitionByDay = (() => {
    const cut = Date.now() - 21 * 24 * 60 * 60 * 1000;
    const perDay = new Map<string, Map<string, number>>();
    for (const d of usersSnap.docs) {
      const created = toDate(d.data().createdAt);
      if (!created || created.getTime() < cut) continue;
      // KST 기준 날짜로 묶는다. UTC로 묶으면 밤 9시 이후 가입이 다음 날로 샌다.
      const day = new Date(created.getTime() + 9 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const ch = acqByUid.get(d.id) ?? 'none';
      const bucket = perDay.get(day) ?? new Map<string, number>();
      bucket.set(ch, (bucket.get(ch) ?? 0) + 1);
      perDay.set(day, bucket);
    }
    return Array.from(perDay.entries())
      .map(([day, m]) => ({
        day,
        total: Array.from(m.values()).reduce((a, b) => a + b, 0),
        channels: Object.fromEntries(m),
      }))
      .sort((a, b) => b.day.localeCompare(a.day));
  })();

  const totalMiniPulseResponses = await (async () => {
    try {
      const cg = collectionGroup(db, 'mini_pulses');
      const snap = await getCountFromServer(cg);
      return snap.data().count;
    } catch (e) {
      noteFailure('미니펄스 응답 수', e);
      return 0;
    }
  })();

  // 3) Mini Pulse with lonely_high tag — sample the most recent 200 docs to
  //    avoid loading everything. Good enough for a dashboard signal.
  let miniPulsesWithLonelyHigh = 0;
  try {
    const cg = collectionGroup(db, 'mini_pulses');
    const recent = await getDocs(query(cg, orderBy('completedAt', 'desc'), limit(200)));
    for (const d of recent.docs) {
      const tags = (d.data().tags as unknown[] | undefined)?.filter(
        (x): x is string => typeof x === 'string',
      ) ?? [];
      if (tags.includes('lonely_high')) miniPulsesWithLonelyHigh++;
    }
  } catch (e) {
    noteFailure('미니펄스 태그 표본', e);
  }

  // 4) Daily Question category counts — derived from the bundled questions
  //    JSON via tag prefix. We don't actually fetch the JSON here; instead the
  //    UI maps the well-known categories. The counter below is for tag→bucket
  //    cross-reference if we ever want to do per-category answer counts.
  const categoryCounts: Record<string, number> = {
    '성향 - 외향성': 0,
    '성향 - 친화성': 0,
    '성향 - 성실성': 0,
    '성향 - 개방성': 0,
    '성향 - 정서안정': 0,
    '문화': 0,
    '트렌드': 0,
    '정서': 0,
    '취향': 0,
    '상태/관계': 0,
  };
  // Map common tag prefixes to category buckets so the bar chart has signal.
  for (const [tag, count] of tagCounter) {
    if (tag.startsWith('e_')) categoryCounts['성향 - 외향성'] += count;
    else if (tag.startsWith('a_')) categoryCounts['성향 - 친화성'] += count;
    else if (tag.startsWith('c_')) categoryCounts['성향 - 성실성'] += count;
    else if (tag.startsWith('o_')) categoryCounts['성향 - 개방성'] += count;
    else if (tag.startsWith('n_')) categoryCounts['성향 - 정서안정'] += count;
    else if (
      tag === 'jung_deep' || tag === 'wide_social' || tag === 'nunchi_high' ||
      tag === 'heung' || tag === 'jeong_calm' || tag === 'peer_only' ||
      tag === 'multi_gen' || tag === 'caregiver_active' || tag === 'sns_active'
    ) categoryCounts['문화'] += count;
    else if (
      tag.startsWith('yold_') || tag.startsWith('self_') ||
      tag === 'pleasure_first' || tag === 'health_first' ||
      tag === 'digital_explorer' || tag === 'digital_help_seek' ||
      tag === 'tech_curious' || tag === 'active_learner' ||
      tag === 'depth_lover' || tag === 'breadth_explorer'
    ) categoryCounts['트렌드'] += count;
    else if (
      tag === 'lonely_high' || tag === 'socially_satisfied' ||
      tag === 'mildly_lonely' || tag.startsWith('meaning_') ||
      tag === 'flow_high' || tag === 'slow_time'
    ) categoryCounts['정서'] += count;
    else if (
      tag === 'morning_person' || tag === 'night_owl' ||
      tag === 'voice_call' || tag === 'text_based' ||
      tag === 'foodie' || tag === 'guided_tour' || tag === 'free_travel'
    ) categoryCounts['취향'] += count;
    else if (tag.startsWith('status_') || tag.startsWith('friend_') || tag === 'activity_friend') {
      categoryCounts['상태/관계'] += count;
    }
  }

  const topTags = Array.from(tagCounter.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([tag, count]) => ({ tag, count }));

  // 원격 문항 뱅크 실측 — 문서 수 + 은퇴 수. 앱은 이 컬렉션이 비어있지 않으면
  // 번들 위에 오버레이(retired 제외)를 적용하므로, total>0 = 원격화 '활성'.
  let remoteQuestionBank = { total: 0, retired: 0 };
  try {
    const snap = await getDocs(collection(db, 'gyeolQuestionBank'));
    let retired = 0;
    for (const d of snap.docs) if (d.data().retired === true) retired++;
    remoteQuestionBank = { total: snap.size, retired };
  } catch (e) {
    noteFailure('원격 질문 뱅크', e);
  }

  return {
    totalUsers: usersSnap.size,
    usersCompletedProfile,
    usersWithTags,
    usersWithEmbedding,
    usersAtDailyCap,
    totalDailyAnswers,
    todaysDailyAnswers,
    avgAnswersPerUser:
      usersWithTags > 0 ? Math.round((totalDailyAnswers / usersWithTags) * 10) / 10 : 0,
    totalMiniPulseResponses,
    miniPulsesWithLonelyHigh,
    topTags,
    categoryCounts,
    gateEligible,
    moimEligible,
    depthBuckets,
    dailyTrend,
    questionStats,
    acquisitionChannels,
    acquisitionAnswered,
    acquisitionByDay,
    remoteQuestionBank,
    warnings,
  };
}

// ─── Onboarding Funnel ──────────────────────────────────────────────────────
// Track where users drop off during onboarding.
//
// Terms-agreement consents live in the backend Postgres (not Firestore), so
// the pre-NICE step boundary isn't observable here — use the GA4 funnel
// (`onboarding_page_view` events) for that resolution. This function buckets
// users by the *Firestore-visible* state, which is plenty for "who got
// stuck mid-flow and never came back".

export type OnboardingStage =
  | 'signed_up'           // Firestore doc exists, no NICE, no profile
  | 'nice_done'           // identityVerified + legalName, but profile blank
  | 'profile_partial'     // some profile fields but missing name OR interests
  | 'completed';          // displayName + (interests OR city) — usable account

/**
 * 왜 이 사람이 signed_up 단계에서 멈췄는지 *추정*. Firestore에 인증 시도
 * 자체가 로깅되지 않아서 확정은 아니고 신호 조합:
 *
 * - failed_recorded: identityVerificationStatus === 'failed' 명시적 기록
 *   (지금은 안 쓰지만 미래 대비 필드가 있음)
 * - likely_attempted: 가입 후 앱을 여러 번 열었음 — NICE 실패나 중간 이탈
 *   가능성 높음. lastActiveAt이 createdAt 대비 상당히 늦음 (>10분).
 * - never_attempted_signal: 가입 직후 lastActiveAt이 거의 안 움직였음 —
 *   본인인증 화면 보고 바로 껐거나 시도 안 함.
 * - unknown: lastActiveAt 자체가 없어서 판단 불가.
 *
 * Phase 2 (Cloud Function attempt logging)이 들어오면 이 필드는 실제 시도
 * 기록으로 교체됩니다.
 */
export type OnboardingAttemptHint =
  | 'failed_recorded'      // FastAPI가 verification_attempts에 명시적 실패 기록
  | 'likely_attempted'     // 확정 attempt 없지만 lastActiveAt이 시도 흔적 시사
  | 'never_attempted_signal' // 확정 attempt 없고 lastActiveAt 정지 → 시도 안 함
  | 'unknown';

/**
 * Backend FastAPI 가 verification_attempts 컬렉션에 기록한 한 사용자의
 * 가장 최근 시도 상태. `attempts_lookup` map으로 uid → 요약 을 미리
 * 계산해서 각 dropoff 에 병합합니다.
 */
export interface VerificationAttemptSummary {
  lastStage: 'init' | 'callback' | null;
  lastStatus: 'started' | 'success' | 'failure' | null;
  lastErrorReason: string | null;
  lastAt: Date | null;
  attemptCount: number;    // init + callback 총 이벤트 수
  failureCount: number;    // status='failure'만
}

export interface OnboardingDeviceInfo {
  platform?: string; // 'iOS' | 'Android' | ...
  model?: string;
  osVersion?: string;
  appVersion?: string;
}

export interface OnboardingDropoff {
  uid: string;
  displayName?: string;
  email?: string;
  stage: OnboardingStage;
  createdAt?: Date;
  updatedAt?: Date;
  lastActiveAt?: Date;
  daysSinceCreated: number;
  minutesSinceLastActive?: number;
  device?: OnboardingDeviceInfo;
  identityVerificationStatus?: string;
  // signed_up 단계에서만 의미 있음 — 왜 인증 못했는지 추정 or 확정.
  attemptHint?: OnboardingAttemptHint;
  // FastAPI가 남긴 실제 시도 기록 요약. 있으면 확정 사유, 없으면 attemptHint 로 추정.
  attemptSummary?: VerificationAttemptSummary;
  // 앱(클라이언트) 계측 — users 문서에 직접 쓴 실제 진행/실패 사유.
  // 백엔드 콜백이 없는 조용한 실패(PASS 리턴 실패 등)를 이게 잡는다.
  //   verificationStage: intro_viewed|started|failed|abandoned|verified|blocked
  //   verificationFailReason: 앱이 잡은 실제 실패 사유 (확정)
  //   verificationAttempts: started 횟수
  //   verificationBlockReason: recordNiceBlocked 사유 — underage|nice_failed|
  //     duplicate_identity. 실패 토스트가 뜰 때마다 앱이 저장한다.
  //   blockedYearOfBirth: 연령 미달(underage) 차단 시 NICE가 준 출생연도.
  verificationStage?: string;
  verificationFailReason?: string;
  verificationAttempts?: number;
  verificationBlockReason?: string;
  blockedYearOfBirth?: number;
}

export interface OnboardingFunnel {
  totalSignedUp: number;
  bySignedUp: number;
  byNiceDone: number;
  byProfilePartial: number;
  byCompleted: number;
  // % of total at each stage (sum = 100)
  pctSignedUp: number;
  pctNiceDone: number;
  pctProfilePartial: number;
  pctCompleted: number;
  // Drop-offs created in last 7 days who never completed — sorted oldest
  // first so we surface the longest-stalled people on top.
  recentDropoffs: OnboardingDropoff[];
  // 본인인증 '안'에서 어디까지 갔나 — 미인증자만, 계측이 붙은 창(가입 30일 내)에서.
  // 전체 퍼널은 "가입 → NICE 완료"까지만 보여줘서, 정작 제일 큰 누수인
  // NICE 단계 내부가 안 보였다(미인증 127명 중 117명이 시도조차 안 함, 2026-08-02).
  niceStages: { key: string; label: string; count: number }[];
  // 계측이 실제로 닿은 비율 — 이 숫자를 모르면 위 분해를 과신하게 된다.
  niceStageCovered: number;
  niceStageTotal: number;
}

/**
 * 최근 N일 verification_attempts를 pull해서 uid → summary map으로 접음.
 * 컬렉션이 없거나 read 실패해도 빈 map을 리턴 (호출자는 fallback heuristic 사용).
 * lastAt 기준으로 각 uid의 가장 최근 이벤트를 보존.
 */
async function loadRecentAttemptSummaries(
  days: number
): Promise<Map<string, VerificationAttemptSummary>> {
  const summary = new Map<string, VerificationAttemptSummary>();
  const from = Timestamp.fromDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
  try {
    const q = query(collection(db, 'verification_attempts'), where('createdAt', '>=', from));
    const snap = await getDocs(q);
    for (const doc of snap.docs) {
      const d = doc.data();
      const uid = d.uid as string | undefined;
      if (!uid) continue;
      const at = (d.createdAt as Timestamp | undefined)?.toDate?.() ?? null;
      const cur = summary.get(uid) ?? {
        lastStage: null,
        lastStatus: null,
        lastErrorReason: null,
        lastAt: null,
        attemptCount: 0,
        failureCount: 0,
      };
      cur.attemptCount++;
      if (d.status === 'failure') cur.failureCount++;
      if (!cur.lastAt || (at && at > cur.lastAt)) {
        cur.lastStage = d.stage ?? null;
        cur.lastStatus = d.status ?? null;
        cur.lastErrorReason = d.errorReason ?? null;
        cur.lastAt = at;
      }
      summary.set(uid, cur);
    }
  } catch (e) {
    // Collection may not exist yet (before backend deploy), or read may fail.
    // Return empty map — the caller falls back to lastActiveAt heuristic.
    console.warn('[loadRecentAttemptSummaries] failed:', e);
  }
  return summary;
}

function classifyOnboardingStage(u: UserProfile): OnboardingStage {
  const niceDone =
    u.identityVerified === true || !!u.identityVerifiedAt || !!u.legalName;
  const hasName = !!u.displayName && u.displayName.trim().length > 0;
  const hasProfileBits = !!u.city || (u.interests && u.interests.length > 0);

  if (!niceDone) return 'signed_up';
  if (!hasName) return 'profile_partial';
  if (!hasProfileBits) return 'profile_partial';
  return 'completed';
}

export async function getOnboardingFunnel(): Promise<OnboardingFunnel> {
  const usersSnap = await getDocs(collection(db, 'users'));
  // 탈퇴 묘비는 퍼널에 없는 사람이다. 묘비의 createdAt이 탈퇴 시각으로 찍힌
  // 건이 있어(2026-11-12), 섞으면 "최근 30일 가입·인증 전·기록 없음"이 부푼다.
  const liveDocs = usersSnap.docs.filter((d) => d.data().isDeleted !== true);
  const total = liveDocs.length;

  let signedUp = 0;
  let niceDone = 0;
  let profilePartial = 0;
  let completed = 0;
  const recentDropoffs: OnboardingDropoff[] = [];

  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  // 앱 계측(verificationStage)이 실제로 붙은 시점. 그 전 가입자는 기록이 없는
  // 게 정상이라, 분해에 섞으면 "기록 없음"만 커져 아무 것도 못 읽는다.
  const instrumentedSince = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const niceStageCount: Record<string, number> = {};
  let niceStageCovered = 0;
  let niceStageTotal = 0;

  // Backend가 verification_attempts에 남긴 지난 30일 시도들을 미리 pull해서
  // uid별 요약. 30일 창은 미완료 사용자가 그 이전에 시도했다가 최근 재접속했을
  // 케이스도 커버. 컬렉션이 없거나 read 실패해도 attemptSummary 없이 진행.
  const attemptsSummary = await loadRecentAttemptSummaries(30);

  for (const d of liveDocs) {
    const data = d.data();
    const profile: UserProfile = {
      id: d.id,
      displayName: data.displayName ?? '',
      email: data.email,
      identityVerified: data.identityVerified,
      identityVerificationStatus: data.identityVerificationStatus,
      identityVerifiedAt: data.identityVerifiedAt?.toDate?.(),
      legalName: data.legalName,
      city: data.city,
      district: data.district,
      interests: data.interests,
      createdAt: data.createdAt?.toDate?.(),
      updatedAt: data.updatedAt?.toDate?.(),
    };

    const stage = classifyOnboardingStage(profile);
    if (stage === 'signed_up') signedUp++;
    else if (stage === 'nice_done') niceDone++;
    else if (stage === 'profile_partial') profilePartial++;
    else completed++;

    // 본인인증 단계 분해 — 아직 인증 안 된 사람만, 계측이 붙은 뒤 가입자만.
    // 그 전 가입자는 기록이 없는 게 당연해서 섞으면 "기록 없음"이 부풀려진다.
    if (data.identityVerified !== true && profile.createdAt
        && profile.createdAt.getTime() >= instrumentedSince) {
      niceStageTotal++;
      const st = (data.verificationStage as string | undefined) ?? '';
      if (st) niceStageCovered++;
      const key = st || 'no_record';
      niceStageCount[key] = (niceStageCount[key] ?? 0) + 1;
    }

    // Surface non-completed users who signed up in the last week.
    if (stage !== 'completed' && profile.createdAt) {
      const createdAtMs = profile.createdAt.getTime();
      if (createdAtMs >= sevenDaysAgo) {
        const lastActiveAt = (data.lastActiveAt as Timestamp | undefined)?.toDate?.();
        const minutesSinceLastActive = lastActiveAt
          ? Math.floor((Date.now() - lastActiveAt.getTime()) / (60 * 1000))
          : undefined;

        // Device extraction. Flutter app writes `users.device: DeviceInfo`
        // (see lib/models/device_info.dart) — we keep the shape flexible in
        // case older accounts have differently named fields.
        const rawDevice = data.device ?? {};
        const device: OnboardingDeviceInfo | undefined =
          rawDevice.platform || rawDevice.model || rawDevice.osVersion || rawDevice.appVersion
            ? {
                platform: rawDevice.platform,
                model: rawDevice.model,
                osVersion: rawDevice.osVersion,
                appVersion: rawDevice.appVersion,
              }
            : undefined;

        // Attempt hint — signed_up 단계에서만 의미. 우선순위:
        //   1) verification_attempts 컬렉션에 실패 기록 있으면 확정 사유
        //   2) users.identityVerificationStatus === 'failed'
        //   3) lastActiveAt 기반 heuristic (backend 로깅 없던 시절 유저 커버)
        // 앱(클라이언트) 계측 — 백엔드 콜백이 없는 조용한 실패까지 잡는 확정 신호.
        const verificationStage = data.verificationStage as string | undefined;
        const verificationFailReason =
          data.verificationFailReason as string | undefined;
        const verificationAttempts =
          typeof data.verificationAttempts === 'number'
            ? data.verificationAttempts
            : undefined;
        // 실패/차단 토스트가 뜰 때마다 앱이 저장한 사유(recordNiceBlocked).
        const verificationBlockReason =
          data.verificationBlockReason as string | undefined;
        const blockedYearOfBirth =
          typeof data.blockedYearOfBirth === 'number'
            ? data.blockedYearOfBirth
            : undefined;

        const attemptSummary = attemptsSummary.get(profile.id);
        let attemptHint: OnboardingAttemptHint | undefined;
        if (stage === 'signed_up') {
          if (
            verificationStage === 'failed' ||
            verificationStage === 'blocked' ||
            verificationBlockReason != null ||
            attemptSummary?.lastStatus === 'failure' ||
            profile.identityVerificationStatus === 'failed'
          ) {
            // 앱이 실패/차단을 명시 기록했으면 확정.
            // (verificationFailReason / verificationBlockReason 이 사유)
            attemptHint = 'failed_recorded';
          } else if (
            verificationStage === 'started' ||
            verificationStage === 'abandoned' ||
            attemptSummary?.lastStatus === 'started'
          ) {
            // Backend init 로그 or 앱이 started/abandoned 기록 = NICE 열고 이탈.
            // 시도는 확정 됨.
            attemptHint = 'likely_attempted';
          } else if (lastActiveAt) {
            const gapMs = lastActiveAt.getTime() - createdAtMs;
            if (gapMs > 10 * 60 * 1000) attemptHint = 'likely_attempted';
            else attemptHint = 'never_attempted_signal';
          } else {
            attemptHint = 'unknown';
          }
        }

        recentDropoffs.push({
          uid: profile.id,
          displayName: profile.displayName,
          email: profile.email,
          stage,
          createdAt: profile.createdAt,
          updatedAt: profile.updatedAt,
          lastActiveAt,
          daysSinceCreated: Math.floor((Date.now() - createdAtMs) / (24 * 60 * 60 * 1000)),
          minutesSinceLastActive,
          device,
          identityVerificationStatus: profile.identityVerificationStatus,
          attemptHint,
          attemptSummary,
          verificationStage,
          verificationFailReason,
          verificationAttempts,
          verificationBlockReason,
          blockedYearOfBirth,
        });
      }
    }
  }

  // Oldest first — longest-stalled people are the most actionable
  // ("they've been stuck for 6 days, time to reach out").
  recentDropoffs.sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));

  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

  return {
    totalSignedUp: total,
    bySignedUp: signedUp,
    byNiceDone: niceDone,
    byProfilePartial: profilePartial,
    byCompleted: completed,
    pctSignedUp: pct(signedUp),
    pctNiceDone: pct(niceDone),
    pctProfilePartial: pct(profilePartial),
    pctCompleted: pct(completed),
    recentDropoffs,
    // 사람이 읽을 순서로 — 흐름을 따라간다. 0인 단계는 화면에서 접는다.
    niceStages: [
      {key: 'no_record', label: '기록 없음'},
      {key: 'intro_viewed', label: '안내만 보고 나감'},
      {key: 'started', label: '시작했는데 안 끝남'},
      {key: 'failed', label: '실패'},
      {key: 'blocked', label: '차단(연령 미달 등)'},
      {key: 'abandoned', label: '중간 이탈'},
    ].map((x) => ({...x, count: niceStageCount[x.key] ?? 0})),
    niceStageCovered,
    niceStageTotal,
  };
}

// ─── Overview Dashboard — Engagement + Device + Signup Trend ─────────────────
// Combined stats used by /dashboard/stats. Each field can also be recomputed
// from other helpers, but bundling into one read keeps the overview page snappy
// and makes cache invariants (all pulled from a single users snapshot) obvious.

export interface DeviceMix {
  ios: number;
  android: number;
  web: number;
  unknown: number;
}

export interface EngagementRollup {
  totalUsers: number;    // 가입 완료(본인인증 통과) 회원 수 — 로그인만 한 사람 제외
  totalSignups: number;  // (참고) users 문서 총 수 = 로그인만 한 사람 포함
  dau: number;           // active in last 24h based on lastActiveAt heartbeat
  wau: number;           // last 7d
  mau: number;           // last 30d
  stickiness: number;    // DAU / MAU as a percentage — DAU >20% of MAU is healthy senior comm
  newLast24h: number;    // 최근 24h 가입 완료(본인인증) 회원
  newLast7d: number;
  newLast30d: number;
  // 회원(본인인증 완료) 구성
  gender: { female: number; male: number; unknown: number };
  ageBuckets: { label: string; count: number }[];
}

export interface SignupTrendPoint {
  date: string; // YYYY-MM-DD, local Asia/Seoul-ish (uses server local — admin is single-user)
  count: number;
}

/**
 * User-doc based engagement snapshot. All metrics come from `lastActiveAt` (a
 * 30-min throttled heartbeat written from the Flutter app foreground) and
 * `createdAt`, so DAU here means "unique users whose most recent foreground
 * fell in the window". For per-day historical DAU with cross-day multi-count,
 * we'd need a session log — GA4 has this but Firestore doesn't; the snapshot
 * DAU is the honest number we can derive without extra instrumentation.
 */
export async function getEngagementRollup(): Promise<EngagementRollup> {
  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const monthAgo = now - 30 * 24 * 60 * 60 * 1000;

  const curYear = new Date().getFullYear();
  const ageBucket = (age: number): string => {
    if (age < 45) return '45세 미만';
    if (age <= 49) return '45–49';
    if (age <= 54) return '50–54';
    if (age <= 59) return '55–59';
    if (age <= 64) return '60–64';
    if (age <= 69) return '65–69';
    return '70+';
  };

  const snap = await getDocs(collection(db, 'users'));
  let verified = 0;
  let dau = 0;
  let wau = 0;
  let mau = 0;
  let newLast24h = 0;
  let newLast7d = 0;
  let newLast30d = 0;
  const gender = { female: 0, male: 0, unknown: 0 };
  const ageCounts: Record<string, number> = {};

  for (const d of snap.docs) {
    const data = d.data();
    // 가입 완료 = 본인인증 통과. 로그인만 한 사람(가입만 함)은 모든 지표에서 제외.
    const isVerified = data.identityVerified === true;
    if (!isVerified) continue;
    verified++;

    const lastActive = (data.lastActiveAt as Timestamp | undefined)?.toMillis();
    if (lastActive !== undefined) {
      if (lastActive >= dayAgo) dau++;
      if (lastActive >= weekAgo) wau++;
      if (lastActive >= monthAgo) mau++;
    }

    // 신규 가입도 '완료' 기준(createdAt 근사).
    const created = (data.createdAt as Timestamp | undefined)?.toMillis();
    if (created !== undefined) {
      if (created >= dayAgo) newLast24h++;
      if (created >= weekAgo) newLast7d++;
      if (created >= monthAgo) newLast30d++;
    }

    // 성별
    const g = String(data.gender ?? '').trim().toLowerCase();
    if (['f', 'female', '여', '여성'].includes(g)) gender.female++;
    else if (['m', 'male', '남', '남성'].includes(g)) gender.male++;
    else gender.unknown++;

    // 나이(생년)
    const yob = Number(data.yearOfBirth ?? data.birthYear ?? data.birthyear);
    if (yob && yob > 1900 && yob < curYear) {
      const b = ageBucket(curYear - yob);
      ageCounts[b] = (ageCounts[b] ?? 0) + 1;
    } else {
      ageCounts['미상'] = (ageCounts['미상'] ?? 0) + 1;
    }
  }

  const ORDER = ['45세 미만', '45–49', '50–54', '55–59', '60–64', '65–69', '70+', '미상'];
  const ageBuckets = ORDER
    .map((label) => ({ label, count: ageCounts[label] ?? 0 }))
    .filter((b) => b.count > 0);

  const stickiness = mau > 0 ? Math.round((dau / mau) * 100) : 0;

  return {
    totalUsers: verified,
    totalSignups: snap.size,
    dau,
    wau,
    mau,
    stickiness,
    newLast24h,
    newLast7d,
    newLast30d,
    gender,
    ageBuckets,
  };
}

/**
 * iOS/Android/Web split from `users.device.platform`. Users without a
 * recorded device (very early accounts, web-first testers) land in `unknown`.
 */
export async function getDeviceMix(): Promise<DeviceMix> {
  const snap = await getDocs(collection(db, 'users'));
  const mix: DeviceMix = { ios: 0, android: 0, web: 0, unknown: 0 };
  for (const d of snap.docs) {
    if (d.data().identityVerified !== true) continue; // 가입 완료 회원만
    const platform = String(d.data().device?.platform ?? '').toLowerCase();
    if (platform.includes('ios')) mix.ios++;
    else if (platform.includes('android')) mix.android++;
    else if (platform.includes('web')) mix.web++;
    else mix.unknown++;
  }
  return mix;
}

/**
 * New-signup daily trend for the last N days. Bucketed by `createdAt` in
 * the browser's local timezone. Zero-filled so the chart always shows the
 * full window, not just days with signups.
 */
export async function getSignupTrend(days: number): Promise<SignupTrendPoint[]> {
  const from = new Date();
  from.setDate(from.getDate() - (days - 1));
  from.setHours(0, 0, 0, 0);
  const fromTs = Timestamp.fromDate(from);

  const q = query(collection(db, 'users'), where('createdAt', '>=', fromTs));
  const snap = await getDocs(q);

  const bucket = new Map<string, number>();
  // Zero-fill so every day in the window has an entry.
  for (let i = 0; i < days; i++) {
    const d = new Date(from);
    d.setDate(d.getDate() + i);
    bucket.set(toDateKey(d), 0);
  }
  snap.forEach((doc) => {
    const data = doc.data();
    if (data.identityVerified !== true) return; // 가입 완료 회원만
    const ts = data.createdAt as Timestamp | undefined;
    if (!ts) return;
    const key = toDateKey(ts.toDate());
    if (bucket.has(key)) bucket.set(key, (bucket.get(key) ?? 0) + 1);
  });

  return Array.from(bucket.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ─── Activity Patterns (from users/{uid}/activity_daily) ─────────────────────
// Flutter AnalyticsService writes a per-day rollup doc per user with the
// hours-active set + per-action counters. Aggregating them gives us the
// "when do our users open the app" and "what do they do when they're in"
// signals — the two questions that drive push timing + product priority.

export interface PeakHourPoint {
  hour: number; // 0-23
  count: number; // unique users active during that hour (across window)
}

export interface EngagementBuckets {
  // Each bucket counts distinct users whose top action in the window falls
  // there. Ordered least → most engaged so the visual reads left-to-right.
  visitOnly: number;      // opened app, no other tracked action
  waveSender: number;     // sent at least one wave
  conversationOpener: number; // opened a chat but hasn't sent yet
  messageSender: number;  // sent at least one message (deepest engagement)
}

export interface ActivityPatterns {
  windowDays: number;
  totalActiveUsers: number;  // distinct users with any activity_daily doc in window
  peakHours: PeakHourPoint[];
  engagementBuckets: EngagementBuckets;
  // "sessions" ≈ heartbeatCount summed across the window; not a true session
  // count (heartbeat is 30-min throttled) but a decent proxy for time-in-app.
  avgHeartbeatsPerUser: number;
  // ── 방문 빈도 — 윈도우 안에서 며칠 들어왔는가 ──────────────────────────
  // 하루 한 번이든 열 번이든 그 날은 '활동일 1일'. 재방문 습관을 보는 축이라
  // 하루 안의 세션 수(heartbeat)와는 일부러 분리한다.
  activeDaysBuckets: { label: string; count: number }[];
  avgActiveDays: number;    // 활동 회원 1인당 평균 활동일수
  medianActiveDays: number; // 절반이 이보다 자주/드물게 — 평균은 헤비유저가 끌어올린다
  dayOfWeek: number[];      // 0=일 … 6=토, 요일별 고유 활동 회원 수
  dauTrend: { dayKey: string; count: number }[]; // 일별 고유 활동 회원(오름차순)
  // 지지난 7일(8~14일 전) 활동자 중 최근 7일에도 온 사람 — 주간 재방문율.
  // windowDays < 14면 계산 불가라 eligible=0.
  weekReturn: { eligible: number; returned: number };
  // 쿼리 실패 시(예: collectionGroup 인덱스 없음) 원문 에러 메시지.
  // Firestore가 인덱스 생성 링크를 여기 담아줘서 UI에서 그대로 노출한다.
  error?: string;
}

function yyyymmdd(d: Date): string {
  return (
    d.getFullYear().toString().padStart(4, '0') +
    (d.getMonth() + 1).toString().padStart(2, '0') +
    d.getDate().toString().padStart(2, '0')
  );
}

/**
 * Aggregate the last N days of `activity_daily` docs across all users.
 * Firestore collection-group query with a single string-range filter on
 * `dayKey` runs without a composite index. Returns zeroed defaults on
 * failure so the page still renders while data is accumulating.
 */
export async function getActivityPatterns(
  days: number,
): Promise<ActivityPatterns> {
  const fromKey = yyyymmdd(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

  const hourCounts = new Array<number>(24).fill(0);
  const uidsInWindow = new Set<string>();
  const uidsWithHour = new Array<Set<string>>(24)
    .fill(null as unknown as Set<string>)
    .map(() => new Set<string>());

  const bucketUsers = {
    messageSender: new Set<string>(),
    conversationOpener: new Set<string>(),
    waveSender: new Set<string>(),
    visitOnly: new Set<string>(),
  };
  let totalHeartbeats = 0;

  // 방문 빈도용: 유저별 활동일 집합 + 날짜별 활동 유저 집합.
  // 같은 collectionGroup 스냅샷에서 다 나오므로 추가 읽기 비용은 없다.
  const dayKeysByUid = new Map<string, Set<string>>();
  const uidsByDay = new Map<string, Set<string>>();

  try {
    // dayKey 범위로 윈도우만 읽는다(효율). collectionGroup 범위 쿼리라
    // firestore.indexes.json의 fieldOverrides(activity_daily.dayKey,
    // COLLECTION_GROUP ASC) 인덱스가 필요하다 — 없으면 FAILED_PRECONDITION.
    const q = query(
      collectionGroup(db, 'activity_daily'),
      where('dayKey', '>=', fromKey),
    );
    const snap = await getDocs(q);
    for (const doc of snap.docs) {
      // Parent path: users/{uid}/activity_daily/{yyyymmdd}
      const uid = doc.ref.parent.parent?.id;
      if (!uid) continue;
      uidsInWindow.add(uid);

      const data = doc.data();

      const dayKey = typeof data.dayKey === 'string' ? data.dayKey : doc.id;
      if (/^\d{8}$/.test(dayKey)) {
        if (!dayKeysByUid.has(uid)) dayKeysByUid.set(uid, new Set());
        dayKeysByUid.get(uid)!.add(dayKey);
        if (!uidsByDay.has(dayKey)) uidsByDay.set(dayKey, new Set());
        uidsByDay.get(dayKey)!.add(uid);
      }

      const hoursActive = Array.isArray(data.hoursActive) ? data.hoursActive : [];
      for (const raw of hoursActive) {
        const h = Number(raw);
        if (Number.isInteger(h) && h >= 0 && h < 24) {
          uidsWithHour[h].add(uid);
        }
      }

      const heartbeats = Number(data.heartbeatCount ?? 0);
      if (Number.isFinite(heartbeats)) totalHeartbeats += heartbeats;

      // Bucket the user at their highest engagement tier. A single user with
      // both waves and messages counts once as "messageSender" (the highest).
      const messages = Number(data.messagesSent ?? 0);
      const conversations = Number(data.conversationsOpened ?? 0);
      const waves = Number(data.wavesSent ?? 0);
      if (messages > 0) bucketUsers.messageSender.add(uid);
      else if (conversations > 0) bucketUsers.conversationOpener.add(uid);
      else if (waves > 0) bucketUsers.waveSender.add(uid);
    }
  } catch (e) {
    console.warn('[getActivityPatterns] failed:', e);
    return {
      windowDays: days,
      totalActiveUsers: 0,
      peakHours: hourCounts.map((_, hour) => ({ hour, count: 0 })),
      engagementBuckets: {
        visitOnly: 0,
        waveSender: 0,
        conversationOpener: 0,
        messageSender: 0,
      },
      avgHeartbeatsPerUser: 0,
      activeDaysBuckets: [],
      avgActiveDays: 0,
      medianActiveDays: 0,
      dayOfWeek: new Array(7).fill(0),
      dauTrend: [],
      weekReturn: { eligible: 0, returned: 0 },
      error: e instanceof Error ? e.message : String(e),
    };
  }

  for (let h = 0; h < 24; h++) hourCounts[h] = uidsWithHour[h].size;

  // Visit-only bucket = active user not caught by any deeper tier.
  for (const uid of uidsInWindow) {
    if (
      !bucketUsers.messageSender.has(uid) &&
      !bucketUsers.conversationOpener.has(uid) &&
      !bucketUsers.waveSender.has(uid)
    ) {
      bucketUsers.visitOnly.add(uid);
    }
  }

  // ── 방문 빈도 파생값 ───────────────────────────────────────────────────────
  const activeDayCounts = [...dayKeysByUid.values()].map((s) => s.size);
  activeDayCounts.sort((a, b) => a - b);
  const sumDays = activeDayCounts.reduce((a, b) => a + b, 0);
  const avgActiveDays = activeDayCounts.length
    ? Math.round((sumDays / activeDayCounts.length) * 10) / 10
    : 0;
  const medianActiveDays = activeDayCounts.length
    ? activeDayCounts[Math.floor((activeDayCounts.length - 1) / 2)]
    : 0;

  // 버킷 경계는 "달에 한 번 / 가끔 / 주 1회쯤 / 주 2~3회 / 거의 매일"을
  // 30일 윈도우 기준으로 옮긴 것. 윈도우가 짧아도 라벨은 그대로 둔다 —
  // 기준이 흔들리면 지난주와 비교를 못 한다.
  const bucketDefs: { label: string; min: number; max: number }[] = [
    { label: '1일', min: 1, max: 1 },
    { label: '2–3일', min: 2, max: 3 },
    { label: '4–7일', min: 4, max: 7 },
    { label: '8–14일', min: 8, max: 14 },
    { label: '15일+', min: 15, max: Infinity },
  ];
  const activeDaysBuckets = bucketDefs.map((b) => ({
    label: b.label,
    count: activeDayCounts.filter((n) => n >= b.min && n <= b.max).length,
  }));

  // 요일별 고유 활동 유저. dayKey(yyyymmdd) → 요일.
  const dowSets = new Array(7).fill(null).map(() => new Set<string>());
  for (const [dayKey, uids] of uidsByDay) {
    const d = new Date(
      Number(dayKey.slice(0, 4)),
      Number(dayKey.slice(4, 6)) - 1,
      Number(dayKey.slice(6, 8)),
    );
    for (const uid of uids) dowSets[d.getDay()].add(uid);
  }

  const dauTrend = [...uidsByDay.entries()]
    .map(([dayKey, uids]) => ({ dayKey, count: uids.size }))
    .sort((a, b) => a.dayKey.localeCompare(b.dayKey));

  // 주간 재방문: 8~14일 전 활동자 중 최근 7일에도 온 비율.
  const weekReturn = { eligible: 0, returned: 0 };
  if (days >= 14) {
    const day = 24 * 60 * 60 * 1000;
    const lastWeekFrom = yyyymmdd(new Date(Date.now() - 7 * day));
    const prevWeekFrom = yyyymmdd(new Date(Date.now() - 14 * day));
    const lastWeekUids = new Set<string>();
    const prevWeekUids = new Set<string>();
    for (const [dayKey, uids] of uidsByDay) {
      if (dayKey >= lastWeekFrom) {
        for (const uid of uids) lastWeekUids.add(uid);
      } else if (dayKey >= prevWeekFrom) {
        for (const uid of uids) prevWeekUids.add(uid);
      }
    }
    weekReturn.eligible = prevWeekUids.size;
    weekReturn.returned = [...prevWeekUids].filter((u) => lastWeekUids.has(u)).length;
  }

  return {
    windowDays: days,
    totalActiveUsers: uidsInWindow.size,
    peakHours: hourCounts.map((count, hour) => ({ hour, count })),
    engagementBuckets: {
      visitOnly: bucketUsers.visitOnly.size,
      waveSender: bucketUsers.waveSender.size,
      conversationOpener: bucketUsers.conversationOpener.size,
      messageSender: bucketUsers.messageSender.size,
    },
    avgHeartbeatsPerUser:
      uidsInWindow.size > 0
        ? Math.round((totalHeartbeats / uidsInWindow.size) * 10) / 10
        : 0,
    activeDaysBuckets,
    avgActiveDays,
    medianActiveDays,
    dayOfWeek: dowSets.map((s) => s.size),
    dauTrend,
    weekReturn,
  };
}

/**
 * 유저별 최근 N일 활동 요약 — 사용자 관리 테이블의 '활동' 컬럼용.
 * getActivityPatterns와 같은 collectionGroup 윈도우 쿼리 하나로,
 * uid → {활동일수, 하트비트 합}을 만든다. 실패하면 빈 맵 — 컬럼은 '-'로
 * 남고 목록 자체는 죽지 않는다.
 */
export interface UserActivitySummary {
  activeDays: number;  // 윈도우 안에 앱을 연 날 수
  heartbeats: number;  // 30분 스로틀 하트비트 합 — 세션 수 근사치
}

export async function getUserActivitySummaries(
  days: number,
): Promise<Record<string, UserActivitySummary>> {
  const fromKey = yyyymmdd(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
  const out: Record<string, UserActivitySummary> = {};
  try {
    const q = query(
      collectionGroup(db, 'activity_daily'),
      where('dayKey', '>=', fromKey),
    );
    const snap = await getDocs(q);
    for (const doc of snap.docs) {
      const uid = doc.ref.parent.parent?.id;
      if (!uid) continue;
      const cur = out[uid] ?? { activeDays: 0, heartbeats: 0 };
      cur.activeDays += 1;
      const hb = Number(doc.data().heartbeatCount ?? 0);
      if (Number.isFinite(hb)) cur.heartbeats += hb;
      out[uid] = cur;
    }
  } catch (e) {
    console.warn('[getUserActivitySummaries] failed:', e);
  }
  return out;
}

// ─── Onboarding / Activation Funnel — "0일차 이탈" ───────────────────────────
//
// 탈퇴 설문은 계정을 '정식 삭제'한 사람만 잡는다. 대부분의 0일차 이탈은
// 삭제도 안 하고 그냥 다시 안 여는 사람이라 설문엔 안 보인다. 이 퍼널은
// 행동 데이터로 그들을 드러낸다:
//   가입 → 결큐 첫 답변(≥1) → 게이트 통과(≥3, 사람이 보임) → 재방문(다른 날 접속)
// 신호 출처:
//   - 가입: users.createdAt
//   - 답변: users/{uid}/dailyQuestions 문서 수 (isAdmin read 허용)
//   - 재방문: users/{uid}/activity_daily 의 dayKey 집합에 가입일보다 뒤 날짜 有

export interface ActivationFunnel {
  windowDays: number;
  signups: number;
  answered1: number;   // 결큐 1개 이상 답함
  gateCleared: number; // 3개 이상 = 사람 리스트 잠금 해제
  returnedEligible: number; // 어제까지 가입(재방문 기회가 있었던 사람)
  returned: number;         // 가입일 이후 다른 날 접속
  // 최근 14일 일별 코호트
  daily: {
    date: string;
    signups: number;
    answered1: number;
    gateCleared: number;
    eligible: number;
    returned: number;
  }[];
  // 실패한 집계. activity_daily 쿼리가 죽으면 returned가 조용히 0이 되어
  // "아무도 안 돌아왔다"로 읽힌다 — 그 둘은 반드시 구분되어야 한다.
  warnings: Array<{ label: string; message: string }>;
}

export async function getActivationFunnel(
  windowDays = 30,
): Promise<ActivationFunnel> {
  const warnings: ActivationFunnel['warnings'] = [];
  const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const fromKey = yyyymmdd(cutoff);
  const todayKey = yyyymmdd(new Date());

  // 1) 코호트: 최근 windowDays 가입자 (createdAt 단일 필드 range+orderBy = 인덱스 불필요)
  const usersSnap = await getDocs(query(
    collection(db, 'users'),
    where('createdAt', '>=', Timestamp.fromDate(cutoff)),
    orderBy('createdAt', 'desc'),
    limit(1000),
  ));
  const cohort = usersSnap.docs
    .map((d) => ({ uid: d.id, createdAt: toDate(d.data().createdAt) }))
    .filter((u): u is { uid: string; createdAt: Date } => !!u.createdAt);

  // 2) 재방문: activity_daily 를 collectionGroup 으로 한 번에 → uid별 활동 날짜 집합
  const activeDays = new Map<string, Set<string>>();
  try {
    const actSnap = await getDocs(query(
      collectionGroup(db, 'activity_daily'),
      where('dayKey', '>=', fromKey),
    ));
    for (const doc of actSnap.docs) {
      const uid = doc.ref.parent.parent?.id;
      const dayKey = String(doc.data().dayKey ?? '');
      if (!uid || !dayKey) continue;
      (activeDays.get(uid) ?? activeDays.set(uid, new Set()).get(uid)!).add(dayKey);
    }
  } catch (e) {
    console.warn('[getActivationFunnel] activity_daily failed:', e);
    warnings.push({
      label: '재방문(활동일) 집계',
      message: e instanceof Error ? e.message : String(e),
    });
  }

  // 3) 답변 수: 유저별 dailyQuestions 카운트 (collectionGroup 권한 이슈 회피 위해
  //    유저별 getCountFromServer, 25개씩 병렬)
  const answerCounts = new Map<string, number>();
  const CHUNK = 25;
  for (let i = 0; i < cohort.length; i += CHUNK) {
    const slice = cohort.slice(i, i + CHUNK);
    await Promise.all(slice.map(async (u) => {
      try {
        const c = await getCountFromServer(
          collection(db, 'users', u.uid, 'dailyQuestions'),
        );
        answerCounts.set(u.uid, c.data().count);
      } catch {
        answerCounts.set(u.uid, 0);
      }
    }));
  }

  // 4) 집계 (+ 일별 코호트)
  const dayAgg = new Map<string, {
    signups: number; answered1: number; gateCleared: number;
    eligible: number; returned: number;
  }>();
  let signups = 0, answered1 = 0, gateCleared = 0, returnedEligible = 0, returned = 0;
  for (const u of cohort) {
    const signupKey = yyyymmdd(u.createdAt);
    const ans = answerCounts.get(u.uid) ?? 0;
    const days = activeDays.get(u.uid) ?? new Set<string>();
    const didReturn = [...days].some((k) => k > signupKey);
    const eligible = signupKey < todayKey; // 재방문 기회가 있었나

    signups++;
    if (ans >= 1) answered1++;
    if (ans >= 3) gateCleared++;
    if (eligible) {
      returnedEligible++;
      if (didReturn) returned++;
    }

    const row = dayAgg.get(signupKey) ?? {
      signups: 0, answered1: 0, gateCleared: 0, eligible: 0, returned: 0,
    };
    row.signups++;
    if (ans >= 1) row.answered1++;
    if (ans >= 3) row.gateCleared++;
    if (eligible) { row.eligible++; if (didReturn) row.returned++; }
    dayAgg.set(signupKey, row);
  }

  const daily = [...dayAgg.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 14)
    .map(([date, r]) => ({ date, ...r }));

  return {
    windowDays, signups, answered1, gateCleared,
    returnedEligible, returned, daily, warnings,
  };
}

// ─── Data Maintenance — Orphan Post Sweep ────────────────────────────────────
//
// `users/{uid}/posts` is a subcollection. The mobile app's public "내 주변에서"
// feed uses a collectionGroup('posts') query, so any post whose parent user
// doc was deleted without cascading the subcollection leaks through and
// renders as "탈퇴한 회원". Going forward, governance_service.delete_account()
// in the backend deletes the posts subcollection before the root user doc,
// so new orphans don't accumulate — this sweep cleans up pre-existing
// orphans from Firebase Console deletes, auth-only deletions, and older
// code paths.

export interface OrphanPostSweepResult {
  scanned: number;
  orphans: number;
  deleted: number;
  errors: number;
  /** Sample of orphan post paths (capped to a small number for UI display). */
  sample: Array<{ uid: string; postId: string; createdAt?: Date | null }>;
  /** Walltime in ms. */
  elapsedMs: number;
}

interface SweepOptions {
  /** If true, count + collect samples but do NOT delete. */
  dryRun: boolean;
  /** Stop after this many posts scanned. 0 = no limit. Default 0. */
  maxScan?: number;
  /** Sample posts to include in result (for UI). Default 10. */
  sampleSize?: number;
}

/**
 * Scan every `users/*\/posts` doc and delete those whose parent user doc no
 * longer exists. Per-uid existence is cached so a user with hundreds of
 * orphan posts costs only one extra Firestore read.
 *
 * Batches deletes 400 at a time (Firestore caps at 500/batch, leaving slack
 * for retries). Idempotent — safe to re-run.
 */
export async function sweepOrphanPosts(
  options: SweepOptions
): Promise<OrphanPostSweepResult> {
  const { dryRun, maxScan = 0, sampleSize = 10 } = options;
  const started = Date.now();

  const parentExistsCache = new Map<string, boolean>();
  const sample: OrphanPostSweepResult['sample'] = [];
  const result: OrphanPostSweepResult = {
    scanned: 0,
    orphans: 0,
    deleted: 0,
    errors: 0,
    sample,
    elapsedMs: 0,
  };

  // Read ALL posts via collectionGroup. For our scale (early product, low
  // thousands of posts) this is well within Firestore's read budget; if we
  // ever cross into the tens-of-thousands range we'd switch to a paged
  // cursor approach. Today the simple version wins.
  const snap = await getDocs(collectionGroup(db, 'posts'));

  // Queue of refs to delete; flushed in 400-doc batches.
  let pendingBatch = writeBatch(db);
  let pendingCount = 0;

  const flushBatch = async () => {
    if (pendingCount === 0) return;
    try {
      await pendingBatch.commit();
      result.deleted += pendingCount;
    } catch (err) {
      console.error('[sweepOrphanPosts] batch commit failed', err);
      result.errors += pendingCount;
    }
    pendingBatch = writeBatch(db);
    pendingCount = 0;
  };

  for (const postDoc of snap.docs) {
    if (maxScan > 0 && result.scanned >= maxScan) break;
    result.scanned += 1;

    try {
      const userRef = postDoc.ref.parent.parent;
      // Defensive: collectionGroup could in principle match a top-level
      // "posts" collection or some `circles/{cid}/posts` we don't own.
      // Constrain strictly to `users/{uid}/posts` to avoid any cross-
      // collection collateral damage.
      if (!userRef || userRef.parent.id !== 'users') continue;

      const uid = userRef.id;
      if (!parentExistsCache.has(uid)) {
        const userSnap = await getDoc(userRef);
        parentExistsCache.set(uid, userSnap.exists());
      }
      if (parentExistsCache.get(uid)) continue; // parent alive → keep

      result.orphans += 1;
      if (sample.length < sampleSize) {
        const data = postDoc.data() as Record<string, unknown>;
        const createdAtRaw = data.createdAt as Timestamp | undefined;
        sample.push({
          uid,
          postId: postDoc.id,
          createdAt: createdAtRaw ? createdAtRaw.toDate() : null,
        });
      }

      if (!dryRun) {
        pendingBatch.delete(postDoc.ref);
        pendingCount += 1;
        if (pendingCount >= 400) {
          await flushBatch();
        }
      }
    } catch (err) {
      result.errors += 1;
      console.error('[sweepOrphanPosts] error on post', postDoc.ref.path, err);
    }
  }

  if (!dryRun) {
    await flushBatch();
  }

  result.elapsedMs = Date.now() - started;
  return result;
}

export interface OrphanTicketSweepResult {
  scanned: number;
  orphans: number;
  deleted: number;
  errors: number;
  /** Sample of orphan ticket paths (capped for UI display). */
  sample: Array<{ uid: string; ticketId: string; type?: string; createdAt?: Date | null }>;
  elapsedMs: number;
}

/**
 * Scan every `users/*\/gyeol_moim_tickets` doc and delete those whose parent
 * user doc no longer exists (탈퇴로 삭제됨) or is marked isDeleted. Same
 * pattern as sweepOrphanPosts — per-uid validity is cached, deletes batch
 * 400 at a time, idempotent (safe to re-run).
 *
 * Going forward the backend delete_account cascades gyeol_moim_tickets, so
 * this only cleans pre-existing orphans (Firebase Console deletes, older
 * code paths).
 */
export async function sweepOrphanTickets(
  options: SweepOptions
): Promise<OrphanTicketSweepResult> {
  const { dryRun, maxScan = 0, sampleSize = 10 } = options;
  const started = Date.now();

  const parentValidCache = new Map<string, boolean>(); // uid → 유효 회원인가
  const sample: OrphanTicketSweepResult['sample'] = [];
  const result: OrphanTicketSweepResult = {
    scanned: 0,
    orphans: 0,
    deleted: 0,
    errors: 0,
    sample,
    elapsedMs: 0,
  };

  const snap = await getDocs(collectionGroup(db, 'gyeol_moim_tickets'));

  let pendingBatch = writeBatch(db);
  let pendingCount = 0;
  const flushBatch = async () => {
    if (pendingCount === 0) return;
    try {
      await pendingBatch.commit();
      result.deleted += pendingCount;
    } catch (err) {
      console.error('[sweepOrphanTickets] batch commit failed', err);
      result.errors += pendingCount;
    }
    pendingBatch = writeBatch(db);
    pendingCount = 0;
  };

  for (const ticketDoc of snap.docs) {
    if (maxScan > 0 && result.scanned >= maxScan) break;
    result.scanned += 1;

    try {
      const userRef = ticketDoc.ref.parent.parent;
      // 엄격히 users/{uid}/gyeol_moim_tickets만 — 다른 컬렉션 오손 방지.
      if (!userRef || userRef.parent.id !== 'users') continue;

      const uid = userRef.id;
      if (!parentValidCache.has(uid)) {
        const userSnap = await getDoc(userRef);
        const valid = userSnap.exists() && userSnap.data()?.isDeleted !== true;
        parentValidCache.set(uid, valid);
      }
      if (parentValidCache.get(uid)) continue; // 유효 회원 → 유지

      result.orphans += 1;
      if (sample.length < sampleSize) {
        const data = ticketDoc.data() as Record<string, unknown>;
        const createdAtRaw = data.createdAt as Timestamp | undefined;
        sample.push({
          uid,
          ticketId: ticketDoc.id,
          type: (data.type as string) ?? undefined,
          createdAt: createdAtRaw ? createdAtRaw.toDate() : null,
        });
      }

      if (!dryRun) {
        pendingBatch.delete(ticketDoc.ref);
        pendingCount += 1;
        if (pendingCount >= 400) {
          await flushBatch();
        }
      }
    } catch (err) {
      result.errors += 1;
      console.error('[sweepOrphanTickets] error on ticket', ticketDoc.ref.path, err);
    }
  }

  if (!dryRun) {
    await flushBatch();
  }

  result.elapsedMs = Date.now() - started;
  return result;
}

// ─── Data Maintenance — 참여자 데이터 정리 ────────────────────────────────
//
// 탈퇴한 회원 ID가 모임(circles.members)과 자리(events.participants)에 남아
// 있으면 인원수가 실제보다 많아 보이고 참여자 목록에 "탈퇴한 회원"이 뜬다.
// 앱 어드민 '도구' 탭에 있던 기능을 2026-12-18 웹으로 옮겼다. 원래는 Cloud
// Function cleanupOrphanedParticipantsManual을 불렀는데, 그 함수는 2026-03-30
// (bloomagain-korea 12cb817)에 지워졌고 — 탈퇴 시 cleanupUserData가 cascade하고
// getCircleMembers가 읽을 때 걸러낸다 — 그래서 여기서는 다른 스윕처럼 어드민
// 권한으로 Firestore를 직접 훑는다(circles·events 쓰기는 isAdmin() 룰).
//
// 탈퇴 판정은 sweepOrphanTickets와 같다: users 문서가 없거나 isDeleted가 true.

export interface OrphanParticipantSweepResult {
  /** 훑은 모임+자리 문서 수. */
  scanned: number;
  /** 탈퇴 ID가 들어 있던 문서 수. */
  orphans: number;
  /** 실제로 고친 문서 수 (dry-run이면 0). */
  deleted: number;
  errors: number;
  /** 빠진 ID 수 합계. */
  removedIds: number;
  sample: Array<{
    /** 문서 경로의 id — SweepSection이 공용으로 쓰는 키. */
    uid: string;
    kind: 'circle' | 'event';
    name?: string;
    removed: number;
    createdAt?: Date | null;
  }>;
  elapsedMs: number;
}

export async function sweepOrphanParticipants(
  options: SweepOptions
): Promise<OrphanParticipantSweepResult> {
  const { dryRun, maxScan = 0, sampleSize = 10 } = options;
  const started = Date.now();

  const validCache = new Map<string, boolean>(); // uid → 유효 회원인가
  const isValidUser = async (uid: string) => {
    if (!validCache.has(uid)) {
      const userSnap = await getDoc(doc(db, 'users', uid));
      validCache.set(uid, userSnap.exists() && userSnap.data()?.isDeleted !== true);
    }
    return validCache.get(uid) as boolean;
  };

  const sample: OrphanParticipantSweepResult['sample'] = [];
  const result: OrphanParticipantSweepResult = {
    scanned: 0,
    orphans: 0,
    deleted: 0,
    errors: 0,
    removedIds: 0,
    sample,
    elapsedMs: 0,
  };

  let pendingBatch = writeBatch(db);
  let pendingCount = 0;
  const flushBatch = async () => {
    if (pendingCount === 0) return;
    try {
      await pendingBatch.commit();
      result.deleted += pendingCount;
    } catch (err) {
      console.error('[sweepOrphanParticipants] batch commit failed', err);
      result.errors += pendingCount;
    }
    pendingBatch = writeBatch(db);
    pendingCount = 0;
  };

  const targets: Array<{
    kind: 'circle' | 'event';
    coll: string;
    listField: 'members' | 'participants';
    countField: 'memberCount' | 'participantCount';
  }> = [
    { kind: 'circle', coll: 'circles', listField: 'members', countField: 'memberCount' },
    { kind: 'event', coll: 'events', listField: 'participants', countField: 'participantCount' },
  ];

  outer: for (const t of targets) {
    const snap = await getDocs(collection(db, t.coll));
    for (const d of snap.docs) {
      if (maxScan > 0 && result.scanned >= maxScan) break outer;
      result.scanned += 1;
      try {
        const data = d.data() as Record<string, unknown>;
        const raw = data[t.listField];
        if (!Array.isArray(raw) || raw.length === 0) continue;
        const ids = raw.filter((x): x is string => typeof x === 'string');
        const kept: string[] = [];
        for (const uid of ids) {
          if (await isValidUser(uid)) kept.push(uid);
        }
        const removed = ids.length - kept.length;
        if (removed === 0) continue;

        result.orphans += 1;
        result.removedIds += removed;
        if (sample.length < sampleSize) {
          const createdAtRaw = data.createdAt as Timestamp | undefined;
          sample.push({
            uid: d.id,
            kind: t.kind,
            name: typeof data.name === 'string' ? data.name : typeof data.title === 'string' ? data.title : undefined,
            removed,
            createdAt: createdAtRaw ? createdAtRaw.toDate() : null,
          });
        }

        if (!dryRun) {
          pendingBatch.update(d.ref, {
            [t.listField]: kept,
            [t.countField]: kept.length,
            updatedAt: Timestamp.now(),
          });
          pendingCount += 1;
          if (pendingCount >= 400) await flushBatch();
        }
      } catch (err) {
        result.errors += 1;
        console.error('[sweepOrphanParticipants] error on doc', d.ref.path, err);
      }
    }
  }

  if (!dryRun) {
    await flushBatch();
  }

  result.elapsedMs = Date.now() - started;
  return result;
}

/**
 * Same pattern as sweepOrphanPosts but for `circles/{cid}/posts` whose parent
 * circle doc no longer exists. Going forward, deleteCircle() above cascades
 * properly; this cleans up posts from circles deleted before that fix
 * landed (or via Firebase Console / older code paths).
 *
 * Also deletes each post's `comments` subcollection — those are leaves of
 * the same dead branch.
 */
export async function sweepOrphanCirclePosts(
  options: SweepOptions
): Promise<OrphanPostSweepResult> {
  const { dryRun, maxScan = 0, sampleSize = 10 } = options;
  const started = Date.now();

  const parentExistsCache = new Map<string, boolean>();
  const sample: OrphanPostSweepResult['sample'] = [];
  const result: OrphanPostSweepResult = {
    scanned: 0,
    orphans: 0,
    deleted: 0,
    errors: 0,
    sample,
    elapsedMs: 0,
  };

  const snap = await getDocs(collectionGroup(db, 'posts'));

  let pendingBatch = writeBatch(db);
  let pendingCount = 0;

  const flushBatch = async () => {
    if (pendingCount === 0) return;
    try {
      await pendingBatch.commit();
      result.deleted += pendingCount;
    } catch (err) {
      console.error('[sweepOrphanCirclePosts] batch commit failed', err);
      result.errors += pendingCount;
    }
    pendingBatch = writeBatch(db);
    pendingCount = 0;
  };

  for (const postDoc of snap.docs) {
    if (maxScan > 0 && result.scanned >= maxScan) break;
    result.scanned += 1;

    try {
      const parentRef = postDoc.ref.parent.parent;
      // Only consider posts whose immediate parent is `circles/{cid}` —
      // ignore `users/{uid}/posts` which is the other sweep's domain.
      if (!parentRef || parentRef.parent.id !== 'circles') continue;

      const cid = parentRef.id;
      if (!parentExistsCache.has(cid)) {
        const circleSnap = await getDoc(parentRef);
        parentExistsCache.set(cid, circleSnap.exists());
      }
      if (parentExistsCache.get(cid)) continue;

      result.orphans += 1;
      if (sample.length < sampleSize) {
        const data = postDoc.data() as Record<string, unknown>;
        const createdAtRaw = data.createdAt as Timestamp | undefined;
        sample.push({
          uid: cid, // reuse the field — UI labels it generically
          postId: postDoc.id,
          createdAt: createdAtRaw ? createdAtRaw.toDate() : null,
        });
      }

      if (!dryRun) {
        // Delete this orphan post's comments subcollection first, then
        // the post itself. Comments per post are small; reading them
        // inline is fine.
        const commentsSnap = await getDocs(
          collection(postDoc.ref, 'comments')
        );
        for (const c of commentsSnap.docs) {
          pendingBatch.delete(c.ref);
          pendingCount += 1;
          if (pendingCount >= 400) await flushBatch();
        }

        pendingBatch.delete(postDoc.ref);
        pendingCount += 1;
        if (pendingCount >= 400) await flushBatch();
      }
    } catch (err) {
      result.errors += 1;
      console.error(
        '[sweepOrphanCirclePosts] error on post',
        postDoc.ref.path,
        err
      );
    }
  }

  if (!dryRun) await flushBatch();

  result.elapsedMs = Date.now() - started;
  return result;
}

// ─── 결 유형 테스트 (무가입) 이벤트 집계 ────────────────────────────────────
//
// 마케팅 웹(tita-app.com/gyeol)의 무가입 결 유형 테스트 이벤트를 백엔드가
// `gyeol_test_events` 컬렉션에 적재한다(익명 — 개인식별정보 없음). 여기서
// 집계해 대시보드에 "몇 명·어떤 유형·어디서·다운 전환"을 보여준다.
//
// 규모 주의: 클라이언트에서 최근 N건만 읽어 집계한다(현재 2000건 캡). 초기
// 볼륨엔 충분. 커지면 백엔드 집계 엔드포인트로 이관.

export interface GyeolStats {
  totals: { start: number; complete: number; share: number; download: number; intro_download: number };
  // 다운클릭 스토어별 집계 (download + intro_download 이벤트의 store 필드 기준)
  downloadStores: { ios: number; android: number };
  completionRate: number; // complete / start
  downloadRate: number; // download / complete
  typeDistribution: { type: string; count: number }[]; // completes 기준, 내림차순
  bySource: { source: string; count: number }[]; // completes 기준, 내림차순
  genderDistribution: { gender: string; count: number }[]; // completes 기준 (f/m/na)
  comfortDistribution: { comfort: string; count: number }[]; // completes 기준 (same/any/opp)
  femaleShare: number; // f / (f+m), 성비 핵심 지표 (na 제외)
  // 다운로드 직전 나이 자기선택 게이트 응답 분포 (age_gate 이벤트).
  ageBandDistribution: { band: string; count: number }[]; // under45/45-54/55-64/65plus, 고정 순서
  ageAnswered: number; // 게이트 응답 총수 (분모)
  underAgeShare: number; // under45 / 전체응답 — 광고가 데려온 45미만 비율(핵심 낭비 지표)
  daily: { date: string; start: number; complete: number }[]; // 최근 14일
  recent: { createdAt?: Date; phase: string; type: string | null; source: string | null }[];
  // 세션(사람) 단위 재구성 — sessionId 있으면 정확, 없으면 유입원+시간창 추정.
  sessionFunnel: { total: number; completed: number; downloaded: number };
  // 다운클릭한 사람들 심층 — "다운까지 간 사람들이 뭘 원하나" + 세그먼트별 전환율.
  downloadInsight: {
    clickers: number; // 다운클릭 세션 수
    completed: number; // 완료 세션 수 (전환율 분모)
    inAppClickers: number; // 인앱 브라우저에서 다운클릭한 세션 수
    inAppKnown: number; // inApp 값이 기록된 다운클릭 세션 수 (분모)
    inAppShare: number; // inApp 비율 (inAppClickers / inAppKnown)
    gender: { f: number; m: number; na: number }; // 다운클릭자 성별
    comfort: { same: number; any: number; opp: number }; // 다운클릭자 누구와
    types: { type: string; count: number }[]; // 다운클릭자 결 유형 top
    sources: { source: string; count: number }[]; // 다운클릭자 유입원 top
    convOverall: number; // 완료→다운 전환율
    convByGender: { f: number; m: number }; // 성별별 완료→다운 전환율
    convByComfort: { same: number; any: number; opp: number }; // 누구와별 전환율
  };
  sessions: {
    source: string;
    type: string | null;
    furthest: 'start' | 'complete' | 'download';
    startedAt?: Date;
    gender: string | null; // f/m/na — 세션에서 관측된 값
    comfort: string | null; // same/any/opp
  }[]; // 최근 세션 여정 (표시용)
  capped: boolean; // 2000건 캡에 걸렸는지
}

export const GYEOL_GENDER_LABELS: Record<string, string> = {
  f: '여성', m: '남성', na: '선택 안 함',
};
export const GYEOL_AGE_LABELS: Record<string, string> = {
  under45: '만 45세 미만', '45-54': '45–54세', '55-64': '55–64세', '65plus': '65세 이상',
};

// ─── 니즈 설문 ("요즘 나에게 필요한 것" — /needs, 5060 광고 퍼널) ────────────
// 겉은 테스트, 속은 수요 설문. situation(자녀독립·이혼·사별·은퇴)=세그먼트,
// activity=모임 주제 수요, worry=광고 첫 줄 각도. 컬렉션: needs_survey_events.

export interface NeedsStats {
  totals: { start: number; complete: number; download: number; share: number };
  completionRate: number; // complete / start
  downloadRate: number; // download / complete
  timeuse: { key: string; count: number }[]; // ⭐ 실태(지금 그 시간을 뭘로 채우나)
  situation: { key: string; count: number }[]; // ⭐ 삶의 변화 세그먼트
  activity: { key: string; count: number }[]; // ⭐ 하고 싶은 것
  worry: { key: string; count: number }[]; // ⭐ 걱정 (광고 각도)
  person: { key: string; count: number }[];
  gender: { key: string; count: number }[];
  funnel: { key: string; count: number }[];
  moment: { key: string; count: number }[];
  ageBand: { key: string; count: number }[];
  // 질문별 도달 세션 수(answer 이벤트 기반) — 어느 질문에서 관두는지.
  stepFunnel: { step: number; label: string; reached: number; abandonedHere: number }[];
  // 누적(집계 기준 변경 전 포함) — 타일 옆에 참고로 표기
  allTotals: { start: number; complete: number; download: number; share: number };
  underAgeShare: number;
  bySource: { source: string; count: number }[];
  // 광고 소재별 성적 — 세션 단위. 2026-08-05에 utm_campaign/content/term
  // 수집을 붙였다. 그 전 세션은 값이 없어 '(태그 이전)'으로 묶인다.
  //
  // 성별을 같이 보는 이유: 쓰레드 유입 완주자 9명이 전원 남성이었다. 채널이
  // 좋아 보였던 게 아니라 남성이 이 퍼널을 잘 통과하는 것이었고, 여성 타겟
  // 광고와 나란히 놓고 비교하면 안 되는 숫자였다(2026-08-05).
  byCreative: {
    source: string; campaign: string; content: string; term: string;
    arrivals: number; q1Abandoned: number; completed: number; downloaded: number;
    women: number; men: number;
  }[];
  // "또는, 직접 쓸게요" 원문 — 보기 밖 수요 발굴의 재료 (최신순).
  customTexts: { dim: string; text: string; createdAt?: Date }[];
  // 설문 건너뛰고 앱만 받는 우회로(2026-08-01 도입). 첫 질문에서 78%가 떠나는데
  // 그때까지 받을 데가 없어서 뚫었다. 열어본 사람 / 실제로 스토어로 나간 사람.
  skip: { open: number; download: number };
  // 나날의 현황 (KST 기준, 오래된 → 최신). 누적 숫자만 보면 소재를 바꾸거나
  // 화면을 고친 날 무슨 일이 있었는지가 평균에 묻힌다.
  //
  // 추가 읽기는 없다 — 질문별 퍼널 때문에 이미 통째로 읽어 둔 스냅샷에서 센다.
  daily: NeedsDay[];
  // 첫 질문 교체 전/후/되돌린 뒤. 라벨이 시기마다 달라 한 표에 못 겹친다.
  //
  // reverted가 따로 필요한 이유: 질문은 '교체 전'과 같지만 조건이 다르다.
  // 앱 받기 버튼 승격(8/4 18:20)과 광고 CTA 변경이 살아 있어서, before와
  // reverted를 견주면 **질문 말고 그 둘의 효과**가 보인다.
  swap: { before: NeedsSwapEra; after: NeedsSwapEra; reverted: NeedsSwapEra };
  // 사람 아닌 접속으로 걸러낸 세션 수(UA 기준, 2026-08-05~ 기록분만).
  excludedNonHuman: number;
  // /enjoy(밝은판) 답. /needs 문항과 한 표에 못 섞는다 — 활동 보기가 다르고
  // (연극·뮤지컬이 여기만 있다) 지역도 여기만 묻는다. 같은 이름 다른 보기를
  // 합치면 어느 설문 숫자인지 아무도 모르게 된다.
  enjoy: {
    respondents: number;      // 한 문항이라도 답한 사람
    downloaded: number;
    activity: { key: string; count: number }[];
    district: { key: string; count: number }[];
    outing: { key: string; count: number }[];
    ageBand: { key: string; count: number }[];
    // 바깥 활동 문항은 2026-08-06 20:5x 배포분부터 들어온다. 그 전 응답자는
    // 이 칸이 비어 있는 게 정상이라 분모를 따로 둔다.
    outingRespondents: number;
    // 자녀 블록(2026-09-25~). 연령을 답한 45세 이상에게만 이어서 묻고, 답에
    // 따라 다음 질문이 갈린다(있어요 → 나이대 → 결혼 → 연락 → 사이 / 없어요 →
    // 상황). step이 질문과 1:1이 아니라 q로 센다.
    //
    // 분모는 "자녀 블록을 본 세션"(그 블록의 q가 하나라도 찍힌 세션)이다.
    // 배포 시각 상수를 두지 않는다 — 상수가 틀리면 응답률이 조용히 틀린다.
    child: {
      seen: number;        // 블록 첫 화면을 본 세션
      answered: number;    // '자녀가 있으세요?'에 답한 세션
      finished: number;    // 갈래 끝(어떤 사이 / 지금 상황)까지 답한 세션
      skipped: number;     // '건너뛰고 결과 보기'
      hasChild: { key: string; count: number }[];
      childAge: { key: string; count: number }[];
      childMarital: { key: string; count: number }[];
      childContact: { key: string; count: number }[];
      childRelation: { key: string; count: number }[];
      noChildStatus: { key: string; count: number }[];
      // 블록 안 어느 질문을 보다가 나갔나(답 없이 pagehide).
      abandonedAt: { key: string; count: number }[];
    };
  };
  // 랜딩별 성적. 아래 다른 표들은 전부 /needs만 센다 — 여기서만 둘을 견준다.
  byVariant: {
    variant: string; label: string; arrivals: number; q1Abandoned: number;
    completed: number; downloaded: number;
  }[];
  // 캡에 걸리면 스냅샷의 가장 오래된 날은 하루치가 다 안 들어온다. 그 날짜를
  // 넘겨 화면에서 잘라낸다 — 반쪽 숫자를 온전한 것처럼 보여주면 안 된다.
  dailyPartialFrom: string | null;
  capped: boolean;
}

// 첫 질문 교체 — 2026-08-04 18:55 KST 배포(웹 36563c7).
// "그 시간을 어떻게 보내세요?"(보기 다섯 중 넷이 자기 고백) → "요즘 어떤 시기를
// 지나고 계세요?"(사실 확인). 도착의 58%가 첫 질문에서 아무것도 안 누르고
// 나가던 걸 고치려는 변경이다.
export const NEEDS_Q_SWAP_AT = new Date('2026-08-04T09:55:00Z');
const Q_SWAP_AT = NEEDS_Q_SWAP_AT.getTime();

// 되돌린 시각. 실험은 여기서 끝났다 — 첫 질문 이탈 56.5% → 70.4%
// (시간대 맞춰도 58.0% → 70.4%, z=2.77 p=0.0056), 완주율 11.0% → 5.6%.
// 시간대도 광고 CTA 변경도 원인이 아니었다(교체 직후 구간부터 이미 69%).
//
// 이 시각 이후 세션은 다시 옛 순서라 '교체 후'에 섞으면 안 된다. 창을 닫아
// 카드가 끝난 실험의 기록으로 남게 한다.
export const NEEDS_Q_REVERT_AT = new Date('2026-08-05T00:35:00Z'); // 09:35 KST
const Q_REVERT_AT = NEEDS_Q_REVERT_AT.getTime();

// 질문 순서 라벨 — 웹 QUESTIONS 순서와 일치해야 한다.
// step은 숫자로만 저장돼서, 교체 전 이벤트의 step 0은 '시간 사용'이고 교체 후는
// '삶의 변화'다. 그래서 라벨을 시기별로 따로 둔다 — 한 벌로 두면 서로 다른
// 질문을 같은 줄에 놓고 견주게 된다.
export const NEEDS_STEP_LABELS = [
  '1. 시간을 어떻게 보내나', '2. 누가 있었으면 순간', '3. 삶의 변화',
  '4. 하고 싶은 것', '5. 편한 사람', '6. 걱정',
  '7. 온라인 vs 만나서', '8. 성별', '9. 연령',
];
// 실험 구간(2026-08-04 18:55 ~ 08-05 09:35)에만 쓰인 순서.
export const NEEDS_STEP_LABELS_SWAPPED = [
  '1. 삶의 변화', '2. 누가 있었으면 순간', '3. 시간을 어떻게 보내나',
  '4. 하고 싶은 것', '5. 편한 사람', '6. 걱정',
  '7. 온라인 vs 만나서', '8. 성별', '9. 연령',
];

export interface NeedsSwapEra {
  title: string; // '교체 전' / '교체 후'
  firstQuestion: string; // 그때 첫 화면에 있던 질문
  base: number; // 도착 세션
  q1Abandoned: number; // 첫 질문에서 아무것도 안 누르고 나감
  complete: number;
  download: number; // 설문 완주 + 건너뛰기 합
  funnel: { step: number; label: string; reached: number; abandonedHere: number }[];
}

export interface NeedsDay {
  day: string; // YYYY-MM-DD (KST)
  start: number;
  complete: number;
  download: number;
  share: number;
  skipOpen: number;
  skipDownload: number;
}

export const NEEDS_LABELS: Record<string, string> = {
  // timeuse (실태)
  tv: 'TV·유튜브', solo_out: '혼자 산책·운동', hobby_alone: '혼자 취미',
  with_people: '친구·모임 만나며', drift: '그냥 흘러가요',
  // situation
  empty_nest: '자녀 독립 (빈 둥지)', spouse_diff: '배우자와 결이 다름', divorce: '이혼 후 새 출발', bereave: '사별',
  retire: '은퇴·일 쉼', no_change: '큰 변화 없음',
  // activity
  walk: '동네 산책', tea: '차 한잔·맛집', culture: '전시·공연 나들이',
  exercise: '운동·등산', travel: '같이 여행', hobby: '취미·배움', chat: '편한 수다',
  // worry
  scam: '사기·이상한 사람', awkward: '어색함', time: '시간 부담', none: '딱히 없음',
  // person — 2026-08-04에 결큐·앱과 같은 축(same/any/opp)으로 통일했다.
  // calm·lively는 그 전 응답이라 라벨을 남긴다(지우면 옛 데이터가 코드로 뜬다).
  same: '동성 친구가 편해요', any: '상관없어요, 결만 맞으면', opp: '이성 친구도 좋아요',
  calm: '조용한 분 (~8/4 폐지)', lively: '활발한 분 (~8/4 폐지)',
  // funnel
  online: '온라인 대화 먼저', offline: '만나서 얼굴 보고',
  // moment
  meal: '맛집 발견했을 때', meal_alone: '혼자 밥 먹을 때', talk: '얘기하고 싶을 때',
  goodnews: '좋은 일 알릴 데 없을 때', sick: '몸이 아픈 날', weekend: '주말·연휴가 길 때',
  // 성별 (결큐와 동일 코드)
  f: '여성', m: '남성', na: '말하지 않음',
  // 연령 5살 밴드 (굵은 밴드는 GYEOL_AGE_LABELS 폴백)
  '45-49': '45–49세', '50-54': '50–54세', '55-59': '55–59세', '60-64': '60–64세',
  // 공통 — "또는, 직접 쓸게요"
  other: '✏️ 직접 입력',
};

// /enjoy 전용 라벨. NEEDS_LABELS와 섞지 않는다 — solo_out이 두 설문에서 뜻이
// 다르다(/needs는 "혼자 산책·운동"이라는 시간 사용, /enjoy는 "혼자서라도 나가는
// 편"이라는 성향). 한 표를 쓰면 어느 한쪽이 반드시 틀린 이름으로 뜬다.
export const ENJOY_LABELS: Record<string, string> = {
  // 하고 싶은 것 — /needs에 없는 연극·뮤지컬이 여기만 있다.
  culture: '전시·공연 나들이', theater: '연극·뮤지컬', travel: '같이 여행',
  tea: '차 한잔·맛집', hobby: '취미·배움', exercise: '운동·등산',
  walk: '동네 산책', chat: '편한 수다',
  // 지역 — 경기·인천은 2026-08-06에 넷으로 쪼갰다. gyeonggi는 그 전 응답이라
  // 남긴다(지우면 옛 데이터가 코드로 뜬다).
  gangnam: '강남·서초·송파', jongno: '종로·중구·용산', mapo: '마포·서대문·은평',
  yeongdeungpo: '영등포·구로·양천·강서', nowon: '노원·도봉·강북·성북',
  gangdong: '광진·성동·동대문·중랑·강동',
  incheon: '인천·부천·김포', gg_north: '고양·파주·의정부',
  gg_south: '성남·용인·수원', gg_west: '안양·광명·안산',
  gyeonggi: '경기·인천 (~8/6 통합 보기)', etc: '그 외 지역',
  // 바깥 활동
  solo_out: '혼자서라도 나가는 편', want_out: '나가고 싶은데 잘 안 됨',
  home: '집이 편함', has_group: '이미 다니는 모임 있음',
  // 연령
  '45-49': '45–49세', '50-54': '50–54세', '55-59': '55–59세', '60-64': '60–64세',
  '65plus': '65세 이상', under45: '45세 미만',
  // 자녀 블록(2026-09-25~)
  yes: '있어요', no: '없어요',
  teen: '10대 이하', '20s': '20대', '30s': '30대', '40plus': '40대 이상',
  all_single: '아직 다 미혼', some_married: '결혼·미혼 섞여 있음', all_married: '다 결혼함',
  daily: '거의 매일', weekly: '주 1~2회', monthly: '월 1~2회', rarely: '명절·특별한 날',
  close: '속 얘기도 하는 사이', ok: '무난함', distant: '좀 서먹함', complicated: '좀 복잡함',
  single: '결혼 안 함', couple: '배우자와 둘이', divorced: '이혼', widowed: '사별',
  na: '말하지 않음',
  // 블록 질문 이름(이탈 지점 표시용)
  hasChild: '자녀 있으세요?', childAge: '자녀 나이대', childMarital: '자녀 결혼',
  childContact: '연락 빈도', childRelation: '어떤 사이', noChildStatus: '지금 상황',
};

export const NEEDS_DIM_LABELS: Record<string, string> = {
  timeuse: '시간을 보내는 법',
  moment: "'누가 있었으면' 순간", situation: '삶의 변화', activity: '하고 싶은 것',
  person: '편한 사람', worry: '걱정', funnel: '온라인/만남',
};

export async function getNeedsStats(): Promise<NeedsStats> {
  // 이벤트 한 벌을 통째로 읽어 다 세던 방식은 응답이 쌓이자 무너졌다. answer·
  // abandon이 완주의 15배라, 상한에 걸리면 잘려 나가는 건 정작 제일 귀한
  // complete다(2026-08-01 기준 94건 중 10건이 이미 안 보였다).
  //
  // 그래서 셋으로 나눈다.
  //   1) 합계 — 서버 집계(count)라 상한도 오차도 없다.
  //   2) 응답 분포 — complete만 따로 읽어 잘릴 일이 없다.
  //   3) 질문별 퍼널 — 세션을 재구성해야 해서 원본이 필요하다. 여기만 상한.
  const CAP = 8000;
  const col = collection(db, 'needs_survey_events');

  const phases = ['start', 'complete', 'download', 'share', 'skip_open', 'skip_download'] as const;
  const counted = await Promise.all(phases.map(async (p) => {
    const agg = await getCountFromServer(query(col, where('phase', '==', p)));
    return [p, agg.data().count] as const;
  }));
  const counts0 = Object.fromEntries(counted) as Record<typeof phases[number], number>;
  const totals = {
    start: counts0.start, complete: counts0.complete,
    download: counts0.download, share: counts0.share,
  };
  const skip = { open: counts0.skip_open, download: counts0.skip_download };

  const compSnap = await getDocs(
    query(col, where('phase', '==', 'complete'), orderBy('createdAt', 'desc'), limit(2000))
  );

  const snap = await getDocs(
    query(col, orderBy('createdAt', 'desc'), limit(CAP))
  );

  const dims = ['timeuse', 'situation', 'activity', 'worry', 'person', 'gender', 'funnel', 'moment', 'ageBand'] as const;
  const counts: Record<string, Map<string, number>> = {};
  dims.forEach((d) => { counts[d] = new Map(); });
  // /enjoy 답 — 세션 단위로 모은다. 이벤트마다 세면 answer와 complete에 같은
  // 값이 두 번 실려 한 사람이 두 번 세진다.
  type EnjoySess = {
    activity?: string; district?: string; outing?: string; ageBand?: string;
    downloaded: boolean;
    // 자녀 블록 — answer 이벤트에 하나씩 실린다. 세션 단위로 마지막 값을 든다.
    hasChild?: string; childAge?: string; childMarital?: string;
    childContact?: string; childRelation?: string; noChildStatus?: string;
    childSeen: boolean; childSkipped: boolean; childAbandonQ?: string;
  };
  const CHILD_QS = new Set([
    'hasChild', 'childAge', 'childMarital', 'childContact', 'childRelation',
    'noChildStatus', 'childSkip',
  ]);
  const enjoyBySid = new Map<string, EnjoySess>();
  // 랜딩 비교 전용 step 맵. /needs가 쓰는 maxStepBySid·abandonStepBySid에
  // 같이 담으면 안 된다 — 그 맵의 키가 allSids로 흘러들어 /needs 퍼널 분모가
  // /enjoy 세션만큼 부풀어 오른다.
  const vMaxStep = new Map<string, number>();
  const vAbandonStep = new Map<string, number>();
  const sourceCount = new Map<string, number>();
  const customTexts: NeedsStats['customTexts'] = [];
  // 질문별 이탈: answer 이벤트의 세션별 최대 step. start만 있고 answer 없는
  // 세션은 Q1도 못 넘긴 것.
  const startSids = new Set<string>();
  const maxStepBySid = new Map<string, number>();
  // 정확 집계 시점(7/28 14:19 KST) = 인트로 제거 + 프리로드 팬텀 차단 배포.
  // 이전 start는 의미가 섞여(버튼클릭/도착/팬텀) 지표에서 제외한다.
  const CLEAN_SINCE = new Date('2026-07-28T05:20:00Z').getTime();
  const eraStartSids = new Set<string>();
  const eraTotals = { start: 0, complete: 0, download: 0, share: 0 };
  // abandon: 세션별 "나갈 때 보던 질문" (답변으로 이어졌으면 무시)
  const abandonStepBySid = new Map<string, number>();
  // 소재별 성적 — 세션 단위로 모은다(이벤트 단위로 세면 한 사람이 여러 번 세진다).
  type CreativeSess = {
    source: string; campaign: string; content: string; term: string;
    gender: string | null; completed: boolean; downloaded: boolean;
  };
  const creativeBySid = new Map<string, CreativeSess>();

  // 사람 아닌 접속 — 서버가 User-Agent로 분류해 남긴 값(2026-08-05~).
  // 그 전 이벤트엔 필드가 없어 판정 불가라 사람으로 둔다(없는 걸 봇으로
  // 몰면 과거 지표가 통째로 흔들린다).
  //
  // 광고 URL을 바꾼 직후 한 시간에 Windows 데스크톱 122건이 몰려 '첫 질문
  // 이탈 94%'가 찍혔던 게 이걸 만든 계기다. 우리 광고는 인스타 모바일
  // 여성 45+ 대상이라 그 트래픽은 사람일 수가 없었다.
  const nonHumanSids = new Set<string>();

  // 랜딩별 성적. /needs(9문항)와 /enjoy(3문항)는 문항 수도 목적도 달라
  // 기존 표들을 그대로 섞으면 둘 다 못 읽는다. 그래서 아래 집계는 전부
  // **/needs만** 세고, 두 랜딩 비교는 이 표 하나로 따로 낸다.
  //
  // variant가 없는(=기존) 이벤트는 /needs다.
  const VARIANT_LABELS: Record<string, string> = {
    needs: '/needs · 9문항 (닫힘)',
    // 문항 수를 이름에 박지 않는다 — 8/6에 셋에서 넷으로 늘었고, 또 바뀐다.
    enjoy: '/enjoy · 밝은판',
  };
  type VarRow = {
    variant: string; label: string; arrivals: number; q1Abandoned: number;
    completed: number; downloaded: number;
  };
  // 랜딩을 가리지 않고 모으는 집합. /needs 전용 집합(eraStartSids 등)은
  // 조기 반환 아래에 있어 /enjoy 세션을 못 담는다.
  const anyStartSids = new Set<string>();
  const anyAnswerSids = new Set<string>();
  const varSess = new Map<string, {
    variant: string; completed: boolean; downloaded: boolean;
  }>();

  // UA 기록이 붙기 전(2026-08-05 15시 배포) 구간을 위한 소급 판정.
  //
  // 오염 구간의 신호가 깨끗하게 갈렸다:
  //     hyd 0~3초  25건 · 인앱 88% · Q1 답함 12%   ← 사람
  //     hyd 10초+  44건 · 인앱  5% · Q1 답함  0%   ← 44명 전원이 아무것도
  //                                                  안 눌렀다. 사람이면
  //                                                  나올 수 없는 숫자다.
  //
  // hyd_ms는 로딩 속도가 아니라 '화면에 실제로 보이기까지'다. 10초 넘게
  // 백그라운드에 있다가 보인 건 미리 열어두고 안 본 접속이다.
  //
  // 인앱은 빼지 않는다 — Meta 인앱 브라우저는 광고를 띄울 때 랜딩을 미리
  // 로드하므로, 그걸 나중에 눌러 연 진짜 사람도 hyd가 크게 나온다.
  //
  // 되돌린 시각부터만 적용한다. 그 전 구간은 hyd가 700ms대라 어차피 안
  // 걸리지만, 이미 읽으신 과거 숫자를 소급해서 바꾸지 않으려는 뜻이 더 크다.
  const FALLBACK_SINCE = Date.parse('2026-08-05T00:35:00Z');
  const FALLBACK_HYD_MS = 10000;
  const hydBySid = new Map<string, number>();
  const inAppBySid = new Map<string, boolean>();
  const hasUaBySid = new Set<string>();

  // 첫 질문 교체(2026-08-04 18:55 KST) 전후를 가르는 선. 세션은 시작 시각으로
  // 한쪽에 붙인다 — 교체 순간에 걸친 세션을 이벤트마다 쪼개면 어느 쪽 숫자도
  // 안 맞는다.
  const swapFirstAtBySid = new Map<string, number>();
  const swapTotals = {
    before: { complete: 0, download: 0 },
    after: { complete: 0, download: 0 },
    reverted: { complete: 0, download: 0 },
  };
  // 나날의 현황 — 같은 스냅샷을 한 번 더 훑는 대신 여기서 같이 센다.
  const dayMap = new Map<string, NeedsDay>();
  const DAY_KEYS: Record<string, keyof NeedsDay> = {
    start: 'start', complete: 'complete', download: 'download',
    share: 'share', skip_open: 'skipOpen', skip_download: 'skipDownload',
  };
  let oldestAt = Infinity;
  const kstDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

  snap.forEach((d) => {
    const x = d.data() as DocumentData;
    const phase = String(x.phase ?? '');
    const sid = (x.sessionId as string) || d.id;
    const at = toDate(x.createdAt)?.getTime() ?? 0;
    const variant = typeof x.variant === 'string' && x.variant ? x.variant : 'needs';

    // 사람/봇 판정은 랜딩과 무관하게 모든 이벤트에서 모은다. 아래 /needs
    // 조기 반환 밑에 두면 /enjoy 이벤트가 판정을 못 받아 봇이 그대로 샌다
    // (실제로 그랬다 — /enjoy 첫 9건 중 6건이 데스크톱인데 안 걸러졌다).
    if (typeof x.ua === 'string' && x.ua) hasUaBySid.add(sid);
    if (x.uaBot === true || x.uaDesktop === true) nonHumanSids.add(sid);
    if (phase === 'start' && typeof x.hydMs === 'number') hydBySid.set(sid, x.hydMs);
    if (typeof x.inApp === 'boolean') inAppBySid.set(sid, x.inApp);
    // 랜딩별로도 start/answer 유무를 알아야 '이탈만 찍힌 세션'을 뺄 수 있다.
    if (at >= CLEAN_SINCE) {
      if (phase === 'start') anyStartSids.add(sid);
      if (phase === 'answer') anyAnswerSids.add(sid);
    }

    if (at >= CLEAN_SINCE) {
      let vs = varSess.get(sid);
      if (!vs) {
        vs = { variant, completed: false, downloaded: false };
        varSess.set(sid, vs);
      }
      if (variant !== 'needs') vs.variant = variant;
      if (phase === 'complete') vs.completed = true;
      if (phase === 'download' || phase === 'skip_download') vs.downloaded = true;
    }

    // 랜딩 비교용 step — 조기 반환 위에서 주워야 /enjoy도 들어온다. 전에는
    // /needs 전용 블록 안에서만 채워서, /enjoy의 "첫 질문 이탈"이 언제나
    // 0으로 떴다. 이탈이 없던 게 아니라 세지를 않은 것이었다(2026-08-06).
    if (!nonHumanSids.has(sid) && typeof x.step === 'number') {
      if (phase === 'answer') {
        vMaxStep.set(sid, Math.max(vMaxStep.get(sid) ?? -1, x.step));
      } else if (phase === 'abandon') {
        vAbandonStep.set(sid, x.step);
      }
    }

    // /enjoy 답 줍기 — 아래 조기 반환보다 위에 있어야 한다. 봇 필터를 여기
    // 아래 뒀다가 /enjoy 봇이 하나도 안 걸러진 적이 있다(2026-08-05).
    if (variant === 'enjoy' && !nonHumanSids.has(sid)) {
      let es = enjoyBySid.get(sid);
      if (!es) {
        es = { downloaded: false, childSeen: false, childSkipped: false };
        enjoyBySid.set(sid, es);
      }
      if (typeof x.activity === 'string' && x.activity) es.activity = x.activity;
      if (typeof x.district === 'string' && x.district) es.district = x.district;
      if (typeof x.outing === 'string' && x.outing) es.outing = x.outing;
      if (typeof x.ageBand === 'string' && x.ageBand) es.ageBand = x.ageBand;
      if (phase === 'download' || phase === 'skip_download') es.downloaded = true;
      // 자녀 블록. "봤다"는 그 블록의 q가 찍힌 이벤트(답·이탈·건너뛰기) 하나면
      // 충분하다. 값은 download 이벤트에도 실리지만(...answers) q 없이 오므로
      // 필드로 줍는다.
      for (const k of ['hasChild', 'childAge', 'childMarital', 'childContact', 'childRelation', 'noChildStatus'] as const) {
        if (typeof x[k] === 'string' && x[k]) es[k] = x[k] as string;
      }
      if (typeof x.q === 'string' && CHILD_QS.has(x.q)) {
        es.childSeen = true;
        if (phase === 'answer' && x.q === 'childSkip') es.childSkipped = true;
        if (phase === 'abandon') es.childAbandonQ = x.q;
      }
    }

    // 아래 집계는 전부 /needs 전용이다. 다른 랜딩이 섞이면 어제까지의 숫자와
    // 이어지지 않아 "왜 갑자기 늘었지"가 된다.
    if (variant !== 'needs') return;

    if (at >= CLEAN_SINCE && phase in eraTotals) {
      eraTotals[phase as keyof typeof eraTotals] += 1;
    }
    const dayField = DAY_KEYS[phase];
    if (at > 0 && dayField) {
      if (at < oldestAt) oldestAt = at;
      const key = kstDay(at);
      let row = dayMap.get(key);
      if (!row) {
        row = { day: key, start: 0, complete: 0, download: 0, share: 0, skipOpen: 0, skipDownload: 0 };
        dayMap.set(key, row);
      }
      (row[dayField] as number) += 1;
    }
    if (phase === 'start') {
      startSids.add(sid);
      if (at >= CLEAN_SINCE) eraStartSids.add(sid);
    }
    if (phase === 'answer' && typeof x.step === 'number' && at >= CLEAN_SINCE) {
      maxStepBySid.set(sid, Math.max(maxStepBySid.get(sid) ?? -1, x.step));
    }
    if (phase === 'abandon' && typeof x.step === 'number' && at >= CLEAN_SINCE) {
      abandonStepBySid.set(sid, x.step);
    }
    if (at >= CLEAN_SINCE) {
      let cs = creativeBySid.get(sid);
      if (!cs) {
        cs = { source: '(태그없음)', campaign: '', content: '', term: '',
          gender: null, completed: false, downloaded: false };
        creativeBySid.set(sid, cs);
      }
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
      if (str(x.source)) cs.source = str(x.source);
      if (str(x.campaign)) cs.campaign = str(x.campaign);
      if (str(x.content)) cs.content = str(x.content);
      if (str(x.term)) cs.term = str(x.term);
      if (str(x.gender)) cs.gender = str(x.gender);
      if (phase === 'complete') cs.completed = true;
      if (phase === 'download' || phase === 'skip_download') cs.downloaded = true;
    }

    // 세션의 가장 이른 시각 — 교체 전/후를 가를 기준.
    if (at >= CLEAN_SINCE && (phase === 'start' || phase === 'answer' || phase === 'abandon')) {
      const prev = swapFirstAtBySid.get(sid);
      if (prev === undefined || at < prev) swapFirstAtBySid.set(sid, at);
    }
    if (at >= CLEAN_SINCE) {
      const side = at >= Q_REVERT_AT
        ? swapTotals.reverted
        : at >= Q_SWAP_AT
          ? swapTotals.after
          : swapTotals.before;
      if (phase === 'complete') side.complete += 1;
      if (phase === 'download' || phase === 'skip_download') side.download += 1;
    }
  });

  // 답 분포는 complete 기준 — 그 한 건에 아홉 답이 다 실려 있다.
  // answer 이벤트도 같은 필드를 들고 다녀서, 섞어 세면 한 사람이 여러 번 세진다.
  compSnap.forEach((d) => {
    const x = d.data() as DocumentData;
    for (const dim of dims) {
      const v = x[dim];
      if (typeof v === 'string' && v) {
        counts[dim].set(v, (counts[dim].get(v) ?? 0) + 1);
      }
      // "직접 입력" 원문 수집 (momentText 등) — 보기 밖 수요의 원석.
      const txt = x[`${dim}Text`];
      if (typeof txt === 'string' && txt.trim() && customTexts.length < 100) {
        customTexts.push({ dim, text: txt.trim(), createdAt: toDate(x.createdAt) });
      }
    }
    const s = (x.source as string) || '(직접/알수없음)';
    sourceCount.set(s, (sourceCount.get(s) ?? 0) + 1);
  });

  const toArr = (m: Map<string, number>) =>
    [...m.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
  const ageTotal = [...counts.ageBand.values()].reduce((a, b) => a + b, 0);

  // 질문별 퍼널을 세션 집합 하나에서 만든다. 교체 전/후로 각각 부르면 같은
  // 코드로 두 벌이 나온다.
  const buildFunnel = (labels: string[], sids: Set<string>) => {
    const rows = labels.map((label, i) => {
      let reached = 0;
      sids.forEach((sid) => { if ((maxStepBySid.get(sid) ?? -1) >= i) reached += 1; });
      // 이 질문을 "보다가" 나간 세션 — 이후 답변으로 이어졌으면(복귀) 제외.
      let abandonedHere = 0;
      sids.forEach((sid) => {
        if (abandonStepBySid.get(sid) === i && (maxStepBySid.get(sid) ?? -1) < i) {
          abandonedHere += 1;
        }
      });
      return { step: i, label, reached, abandonedHere };
    });
    // 기준선: '시작' 세션 — Q1 전에 나간 사람이 여기서 보인다.
    rows.unshift({ step: -1, label: '도착 (실제 본)', reached: sids.size, abandonedHere: 0 });
    return rows;
  };

  // answer는 있는데 start가 유실(네트워크)된 세션도 기준선에 포함한다.
  // start 없이 abandon만 있는 세션은 도착으로 세지 않는다.
  //
  // start는 화면에 **보일 때만** 쏘게 돼 있는데(프리로드 팬텀 차단), abandon은
  // pagehide에서 무조건 쏜다. 그래서 한 번도 보이지 않은 페이지가 "도착해서
  // 첫 질문에 이탈"로 잡혔다. 계측 자체의 구멍이다.
  //
  // 평소엔 3%라 티가 안 났는데(교체 전 1134건 중 35건), 광고 URL을 바꾼 뒤
  // 검사 트래픽이 몰린 구간에선 30%까지 올라 지표를 통째로 왜곡했다.
  //
  // answer가 하나라도 있으면 남긴다 — 그건 start가 네트워크로 유실된 진짜
  // 사람이다.
  const abandonOnlySids = new Set<string>();
  abandonStepBySid.forEach((_, sid) => {
    if (eraStartSids.has(sid)) return;
    if (maxStepBySid.has(sid)) return;
    abandonOnlySids.add(sid);
  });

  // hyd(화면에 실제로 보이기까지)가 비정상적으로 크고 인앱도 아닌 세션은
  // 사람이 아니다. 미리 열어두고 안 본 접속 — URL 검사기가 그렇게 움직인다.
  //
  // UA가 있어도 적용한다. 처음엔 "UA가 있으면 그게 진실"이라며 건너뛰었는데,
  // 검사기가 iPhone/Android UA를 달고 오면 그대로 샜다. 실제로 /enjoy 첫
  // 트래픽에서 hyd 23.7초·23.6초짜리 둘이 '사람'으로 남았다(정상 구간은 700ms대).
  //
  // 인앱은 뺀다 — Meta 인앱 브라우저는 광고를 띄울 때 랜딩을 미리 로드하므로,
  // 그걸 나중에 눌러 연 진짜 사람도 hyd가 크게 나온다.
  const allSeen = new Set([...hydBySid.keys(), ...anyStartSids]);
  allSeen.forEach((sid) => {
    if (nonHumanSids.has(sid)) return;
    const hyd = hydBySid.get(sid);
    if (hyd === undefined || hyd < FALLBACK_HYD_MS) return;
    if (inAppBySid.get(sid) === true) return;
    nonHumanSids.add(sid);
  });

  const allSids = new Set([...eraStartSids, ...maxStepBySid.keys(), ...abandonStepBySid.keys()]);
  // 사람 아닌 세션은 퍼널·비교에서 뺀다. 몇 건을 뺐는지는 화면에 남긴다 —
  // 조용히 빼면 "어제보다 왜 줄었지"가 된다.
  abandonOnlySids.forEach((sid) => nonHumanSids.add(sid));
  const excludedNonHuman = [...allSids].filter((sid) => nonHumanSids.has(sid)).length;
  nonHumanSids.forEach((sid) => allSids.delete(sid));
  const beforeSids = new Set<string>();
  const afterSids = new Set<string>();
  const revertedSids = new Set<string>();
  allSids.forEach((sid) => {
    const at = swapFirstAtBySid.get(sid);
    if (at === undefined) return;
    if (at >= Q_REVERT_AT) revertedSids.add(sid);
    else if (at >= Q_SWAP_AT) afterSids.add(sid);
    else beforeSids.add(sid);
  });

  const stepFunnel = buildFunnel(NEEDS_STEP_LABELS, allSids);

  const era = (
    title: string, firstQuestion: string, sids: Set<string>,
    labels: string[], tot: { complete: number; download: number },
  ): NeedsSwapEra => {
    const funnel = buildFunnel(labels, sids);
    return {
      title, firstQuestion,
      base: sids.size,
      q1Abandoned: funnel.find((f) => f.step === 0)?.abandonedHere ?? 0,
      complete: tot.complete,
      download: tot.download,
      funnel,
    };
  };
  const swap = {
    before: era('교체 전 (~8/4 18:55)', '그 시간을 어떻게 보내세요?',
      beforeSids, NEEDS_STEP_LABELS, swapTotals.before),
    after: era('교체 후 (8/4 18:55 ~ 8/5 09:35, 종료)',
      '요즘 어떤 시기를 지나고 계세요?', afterSids,
      NEEDS_STEP_LABELS_SWAPPED, swapTotals.after),
    reverted: era('되돌린 뒤 (8/5 09:35 ~ 지금)',
      '그 시간을 어떻게 보내세요?', revertedSids,
      NEEDS_STEP_LABELS, swapTotals.reverted),
  };

  // 소재별 집계. 태그를 붙이기 전 세션은 campaign/content가 비어 있어
  // '(태그 이전)' 한 줄로 뭉친다 — 없는 값을 있는 척 쪼개지 않는다.
  const cmap = new Map<string, NeedsStats['byCreative'][number]>();
  creativeBySid.forEach((cs, sid) => {
    if (nonHumanSids.has(sid)) return;
    const tagged = cs.campaign || cs.content || cs.term;
    const key = [cs.source, tagged ? cs.campaign : '(태그 이전)', cs.content, cs.term].join('\u0000');
    let row = cmap.get(key);
    if (!row) {
      row = { source: cs.source, campaign: tagged ? cs.campaign : '(태그 이전)',
        content: cs.content, term: cs.term,
        arrivals: 0, q1Abandoned: 0, completed: 0, downloaded: 0, women: 0, men: 0 };
      cmap.set(key, row);
    }
    row.arrivals += 1;
    if (abandonStepBySid.get(sid) === 0 && (maxStepBySid.get(sid) ?? -1) < 0) row.q1Abandoned += 1;
    if (cs.completed) row.completed += 1;
    if (cs.downloaded) row.downloaded += 1;
    if (cs.gender === 'f') row.women += 1;
    if (cs.gender === 'm') row.men += 1;
  });
  const byCreative = [...cmap.values()].sort((a, b) => b.arrivals - a.arrivals).slice(0, 40);

  // 랜딩별 집계 — 사람 아닌 세션은 여기서도 뺀다.
  const vmap = new Map<string, VarRow>();
  varSess.forEach((vs, sid) => {
    if (nonHumanSids.has(sid)) return;
    // start도 answer도 없이 abandon만 찍힌 세션은 화면에 뜬 적이 없다.
    // /needs와 같은 규칙을 여기에도 적용한다.
    if (!anyStartSids.has(sid) && !anyAnswerSids.has(sid)) return;
    let row = vmap.get(vs.variant);
    if (!row) {
      row = {
        variant: vs.variant,
        label: VARIANT_LABELS[vs.variant] ?? vs.variant,
        arrivals: 0, q1Abandoned: 0, completed: 0, downloaded: 0,
      };
      vmap.set(vs.variant, row);
    }
    row.arrivals += 1;
    if (vAbandonStep.get(sid) === 0 && (vMaxStep.get(sid) ?? -1) < 0) {
      row.q1Abandoned += 1;
    }
    if (vs.completed) row.completed += 1;
    if (vs.downloaded) row.downloaded += 1;
  });
  const enjoySess = [...enjoyBySid.values()].filter(
    (e) => e.activity || e.district || e.outing || e.ageBand,
  );
  const enjoyTally = (pick: (e: EnjoySess) => string | undefined) => {
    const m = new Map<string, number>();
    enjoySess.forEach((e) => {
      const v = pick(e);
      if (v) m.set(v, (m.get(v) ?? 0) + 1);
    });
    return toArr(m);
  };
  const enjoy: NeedsStats['enjoy'] = {
    respondents: enjoySess.length,
    downloaded: enjoySess.filter((e) => e.downloaded).length,
    activity: enjoyTally((e) => e.activity),
    district: enjoyTally((e) => e.district),
    outing: enjoyTally((e) => e.outing),
    ageBand: enjoyTally((e) => e.ageBand),
    outingRespondents: enjoySess.filter((e) => e.outing).length,
    child: (() => {
      const tally = (pick: (e: EnjoySess) => string | undefined) => {
        const m = new Map<string, number>();
        enjoySess.forEach((e) => { const v = pick(e); if (v) m.set(v, (m.get(v) ?? 0) + 1); });
        return toArr(m);
      };
      return {
        seen: enjoySess.filter((e) => e.childSeen).length,
        answered: enjoySess.filter((e) => e.hasChild).length,
        finished: enjoySess.filter((e) => e.childRelation || e.noChildStatus).length,
        skipped: enjoySess.filter((e) => e.childSkipped).length,
        hasChild: tally((e) => e.hasChild),
        childAge: tally((e) => e.childAge),
        childMarital: tally((e) => e.childMarital),
        childContact: tally((e) => e.childContact),
        childRelation: tally((e) => e.childRelation),
        noChildStatus: tally((e) => e.noChildStatus),
        // 이탈 뒤에 답으로 이어졌으면(돌아와서 계속) 이탈로 안 센다.
        abandonedAt: tally((e) => (e.childAbandonQ && !(e.childRelation || e.noChildStatus || e.childSkipped) ? e.childAbandonQ : undefined)),
      };
    })(),
  };

  const byVariant = [...vmap.values()].sort((a, b) => b.arrivals - a.arrivals);

  // 캡에 걸렸을 때만 잘라낸다. 안 걸렸으면 가장 오래된 날이 곧 데이터의
  // 시작이라 그 하루는 온전하다.
  const dailyPartialFrom = snap.size >= CAP && Number.isFinite(oldestAt) ? kstDay(oldestAt) : null;
  const daily = [...dayMap.values()]
    .filter((r) => !dailyPartialFrom || r.day > dailyPartialFrom)
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(-21); // 화면은 14일을 쓰고, 나머지 7일은 직전 주 비교용

  return {
    // 상단 타일은 정확 집계(7/28 14:19 KST) 이후만 — 그 전 start는 의미가
    // 섞인 숫자라 버린다. 응답 분포는 전체 complete 기준 유지.
    totals: eraTotals,
    allTotals: totals,
    completionRate: eraTotals.start ? eraTotals.complete / eraTotals.start : 0,
    downloadRate: eraTotals.complete ? eraTotals.download / eraTotals.complete : 0,
    timeuse: toArr(counts.timeuse),
    situation: toArr(counts.situation),
    activity: toArr(counts.activity),
    worry: toArr(counts.worry),
    person: toArr(counts.person),
    gender: toArr(counts.gender),
    funnel: toArr(counts.funnel),
    moment: toArr(counts.moment),
    ageBand: toArr(counts.ageBand),
    stepFunnel,
    underAgeShare: ageTotal ? (counts.ageBand.get('under45') ?? 0) / ageTotal : 0,
    byCreative,
    enjoy,
    byVariant,
    excludedNonHuman,
    bySource: [...sourceCount.entries()]
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count),
    customTexts,
    skip,
    daily,
    dailyPartialFrom,
    swap,
    // 상한에 걸리면 퍼널만 최근 구간 기준이 된다(합계·분포는 영향 없음).
    capped: snap.size >= CAP,
  };
}
export const GYEOL_COMFORT_LABELS: Record<string, string> = {
  same: '동성 친구가 편해요', any: '상관없어요, 결만 맞으면', opp: '이성 친구도 좋아요',
};

const GYEOL_TYPE_NAMES: Record<string, string> = {
  FDP: '다정한 정원사', FDL: '따뜻한 즉흥파', FBP: '동네 분위기 메이커',
  FBL: '흥 많은 마당발', SDP: '조용한 진심', SDL: '느긋한 사색가',
  SBP: '선을 지키는 다정', SBL: '편안한 산책 친구',
};

// 4글자 코드(기본유형+기질, 예: SDLW)를 3글자 기본유형(SDL)으로 접는다.
// 같은 유형이 기질별로 갈려 집계가 두 줄로 쪼개지는 걸 막는다.
export function baseGyeolType(code: string | null): string | null {
  if (!code) return code;
  if (code.length >= 4 && GYEOL_TYPE_NAMES[code.slice(0, 3)]) return code.slice(0, 3);
  return code;
}

export function gyeolTypeLabel(code: string | null): string {
  if (!code) return '—';
  const base = baseGyeolType(code) ?? code;
  return GYEOL_TYPE_NAMES[base] ? `${GYEOL_TYPE_NAMES[base]} (${base})` : code;
}

export async function getGyeolStats(): Promise<GyeolStats> {
  const CAP = 2000;
  const snap = await getDocs(
    query(collection(db, 'gyeol_test_events'), orderBy('createdAt', 'desc'), limit(CAP))
  );

  // intro_download = 인트로에서 테스트 건너뛰고 바로 앱 받기 클릭. RANK에 없어
  // 세션 여정(시작→완료→다운)엔 안 섞이고, 여기 totals로만 별도 집계된다.
  const totals = { start: 0, complete: 0, share: 0, download: 0, intro_download: 0 };
  const downloadStores = { ios: 0, android: 0 };
  const typeCount = new Map<string, number>();
  const sourceCount = new Map<string, number>();
  const genderCount = new Map<string, number>();
  const comfortCount = new Map<string, number>();
  // 다운로드 직전 나이 자기선택 게이트 응답(age_gate 이벤트의 ageBand).
  // under45 = 만 45세 미만(설치 전 차단). 광고가 데려온 45미만 비율 = 핵심 누수 지표.
  const ageBandCount = new Map<string, number>();
  const dayMap = new Map<string, { start: number; complete: number }>();
  const recent: GyeolStats['recent'] = [];
  // 세션 재구성용 원본 이벤트 수집 (시간순 정렬은 아래에서).
  const events: { sessionId: string | null; phase: string; type: string | null; source: string | null; gender: string | null; comfort: string | null; inApp: boolean | null; createdAt?: Date }[] = [];

  snap.forEach((d) => {
    const data = d.data() as DocumentData;
    const phase = String(data.phase ?? '');
    if (phase in totals) totals[phase as keyof typeof totals] += 1;

    // 다운 클릭 스토어별 집계 (download·intro_download 이벤트의 store)
    if (phase === 'download' || phase === 'intro_download') {
      const st = String(data.store ?? '');
      if (st === 'ios' || st === 'android') downloadStores[st] += 1;
    }

    // 나이 자기선택 게이트 응답 집계 (age_gate 이벤트의 ageBand)
    if (phase === 'age_gate') {
      const ab = String(data.ageBand ?? '');
      if (ab === 'under45' || ab === '45-54' || ab === '55-64' || ab === '65plus') {
        ageBandCount.set(ab, (ageBandCount.get(ab) ?? 0) + 1);
      }
    }

    const type = (data.gyeolType ?? null) as string | null;
    const source = (data.source ?? null) as string | null;
    const gender = (data.gender ?? null) as string | null;
    const comfort = (data.comfort ?? null) as string | null;
    const sessionId = (data.sessionId ?? null) as string | null;
    const inApp = (typeof data.inApp === 'boolean' ? data.inApp : null) as boolean | null;
    const createdAt = toDate(data.createdAt);
    events.push({ sessionId, phase, type, source, gender, comfort, inApp, createdAt });

    if (phase === 'complete') {
      const bt = baseGyeolType(type);
      if (bt) typeCount.set(bt, (typeCount.get(bt) ?? 0) + 1);
      const s = source || '(직접/알수없음)';
      sourceCount.set(s, (sourceCount.get(s) ?? 0) + 1);
      if (gender) genderCount.set(gender, (genderCount.get(gender) ?? 0) + 1);
      if (comfort) comfortCount.set(comfort, (comfortCount.get(comfort) ?? 0) + 1);
    }
    if ((phase === 'start' || phase === 'complete') && createdAt) {
      const key = createdAt.toISOString().slice(0, 10);
      const row = dayMap.get(key) ?? { start: 0, complete: 0 };
      if (phase === 'start') row.start += 1;
      else row.complete += 1;
      dayMap.set(key, row);
    }
    if (recent.length < 40) {
      recent.push({ createdAt, phase, type, source });
    }
  });

  const typeDistribution = [...typeCount.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count);
  const bySource = [...sourceCount.entries()]
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count);
  // 유형 순서 고정(f, any, opp / f, m, na)으로 뒀다면 좋지만, 단순 내림차순으로.
  const genderDistribution = [...genderCount.entries()]
    .map(([gender, count]) => ({ gender, count }))
    .sort((a, b) => b.count - a.count);
  const comfortDistribution = [...comfortCount.entries()]
    .map(([comfort, count]) => ({ comfort, count }))
    .sort((a, b) => b.count - a.count);
  const fCount = genderCount.get('f') ?? 0;
  const mCount = genderCount.get('m') ?? 0;
  const femaleShare = fCount + mCount > 0 ? fCount / (fCount + mCount) : 0;
  const daily = [...dayMap.entries()]
    .map(([date, v]) => ({ date, ...v }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-14);

  // ── 세션(사람) 단위 재구성 ────────────────────────────────────────────────
  // sessionId가 있으면 그걸로 정확히 묶고, 없으면(레거시) 유입원 계열 + 20분
  // 시간창으로 추정한다. 'start'는 항상 새 세션을 연다. 완료/공유/다운은 같은
  // 계열의 최근 열린 세션에 붙인다(없거나 시간창 초과면 새 세션 = start 유실).
  type Sess = { source: string | null; type: string | null; furthest: number; startedAt?: Date; lastAt?: Date; gender?: string | null; comfort?: string | null; inApp?: boolean | null };
  const RANK: Record<string, number> = { start: 1, complete: 2, share: 2, download: 3 };
  const famOf = (s: string | null): string => {
    const x = (s ?? '').toLowerCase();
    if (x.includes('threads')) return 'threads';
    if (x === 'ig' || x.includes('instagram')) return 'instagram';
    if (x === 'fb' || x.includes('facebook')) return 'facebook';
    if (x.includes('tita-app')) return 'direct';
    return x || 'direct';
  };
  const WINDOW = 20 * 60 * 1000; // 20분
  const sessBySid = new Map<string, Sess>();
  const openByFam = new Map<string, Sess>();
  const allSessions: Sess[] = [];
  const asc = events
    .filter((e) => e.createdAt)
    .sort((a, b) => a.createdAt!.getTime() - b.createdAt!.getTime());
  for (const e of asc) {
    const rank = RANK[e.phase] ?? 0;
    if (!rank) continue;
    let sess: Sess | undefined;
    if (e.sessionId) {
      sess = sessBySid.get(e.sessionId);
      if (!sess) {
        sess = { source: e.source, type: null, furthest: 0 };
        sessBySid.set(e.sessionId, sess);
        allSessions.push(sess);
      }
    } else {
      const fam = famOf(e.source);
      const open = openByFam.get(fam);
      if (
        e.phase !== 'start' &&
        open &&
        open.lastAt &&
        e.createdAt!.getTime() - open.lastAt.getTime() <= WINDOW
      ) {
        sess = open;
      } else {
        sess = { source: e.source, type: null, furthest: 0 };
        openByFam.set(fam, sess);
        allSessions.push(sess);
      }
    }
    if (rank > sess.furthest) sess.furthest = rank;
    if (e.type && !sess.type) sess.type = e.type;
    if (e.gender && !sess.gender) sess.gender = e.gender;
    if (e.comfort && !sess.comfort) sess.comfort = e.comfort;
    if (e.inApp != null && sess.inApp == null) sess.inApp = e.inApp;
    if (e.phase === 'start' && !sess.startedAt) sess.startedAt = e.createdAt;
    if (!sess.source && e.source) sess.source = e.source;
    sess.lastAt = e.createdAt;
  }
  const sessionFunnel = {
    total: allSessions.length,
    completed: allSessions.filter((s) => s.furthest >= 2).length,
    downloaded: allSessions.filter((s) => s.furthest >= 3).length,
  };

  // ── 다운클릭 심층 — 완료 이상 세션을 세그먼트로 쪼개 "뭘 원하는 사람이 다운까지
  //    가나 / 어느 세그먼트가 다운 전환이 낮나"를 본다.
  const complSess = allSessions.filter((s) => s.furthest >= 2);
  const dlSess = allSessions.filter((s) => s.furthest >= 3);
  const gSplit = (arr: Sess[]) => {
    let f = 0, m = 0, na = 0;
    for (const s of arr) { if (s.gender === 'f') f++; else if (s.gender === 'm') m++; else na++; }
    return { f, m, na };
  };
  const cSplit = (arr: Sess[]) => {
    let same = 0, any = 0, opp = 0;
    for (const s of arr) { if (s.comfort === 'same') same++; else if (s.comfort === 'any') any++; else if (s.comfort === 'opp') opp++; }
    return { same, any, opp };
  };
  const rate = (num: number, den: number) => (den > 0 ? num / den : 0);
  const dlGender = gSplit(dlSess);
  const compGender = gSplit(complSess);
  const dlComfort = cSplit(dlSess);
  const compComfort = cSplit(complSess);
  const dlTypeCount = new Map<string, number>();
  const dlSourceCount = new Map<string, number>();
  for (const s of dlSess) {
    const bt = baseGyeolType(s.type ?? null);
    if (bt) dlTypeCount.set(bt, (dlTypeCount.get(bt) ?? 0) + 1);
    const src = s.source || '(직접/알수없음)';
    dlSourceCount.set(src, (dlSourceCount.get(src) ?? 0) + 1);
  }
  // 인앱 브라우저(인스타·페북·카톡 등)에서 다운클릭한 비율 — 스토어 핸드오프가
  // 깨지는 "클릭했는데 설치 안 됨" 누수의 대표 원인. inApp 값이 있는 세션만 분모.
  const dlInAppKnown = dlSess.filter((s) => s.inApp != null);
  const dlInApp = dlInAppKnown.filter((s) => s.inApp === true).length;

  const downloadInsight = {
    clickers: dlSess.length,
    completed: complSess.length,
    inAppClickers: dlInApp,
    inAppKnown: dlInAppKnown.length,
    inAppShare: rate(dlInApp, dlInAppKnown.length),
    gender: dlGender,
    comfort: dlComfort,
    types: [...dlTypeCount.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count).slice(0, 6),
    sources: [...dlSourceCount.entries()].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count).slice(0, 8),
    convOverall: rate(dlSess.length, complSess.length),
    convByGender: { f: rate(dlGender.f, compGender.f), m: rate(dlGender.m, compGender.m) },
    convByComfort: {
      same: rate(dlComfort.same, compComfort.same),
      any: rate(dlComfort.any, compComfort.any),
      opp: rate(dlComfort.opp, compComfort.opp),
    },
  };
  const furthestLabel = (f: number): 'start' | 'complete' | 'download' =>
    f >= 3 ? 'download' : f >= 2 ? 'complete' : 'start';
  const sessions = allSessions
    .map((s) => ({
      source: s.source ?? '—',
      type: s.type,
      furthest: furthestLabel(s.furthest),
      startedAt: s.startedAt ?? s.lastAt,
      gender: s.gender ?? null,
      comfort: s.comfort ?? null,
    }))
    .sort((a, b) => (b.startedAt?.getTime() ?? 0) - (a.startedAt?.getTime() ?? 0))
    .slice(0, 50);

  // 나이 밴드 분포 — 고정 순서(젊은→많은)로. underAgeShare = 45미만/전체응답 =
  // "광고가 데려온 트래픽 중 얼마가 애초에 가입 불가인가"(핵심 낭비 지표).
  const AGE_ORDER = ['under45', '45-54', '55-64', '65plus'];
  const ageAnswered = [...ageBandCount.values()].reduce((a, b) => a + b, 0);
  const ageBandDistribution = AGE_ORDER
    .map((band) => ({ band, count: ageBandCount.get(band) ?? 0 }))
    .filter((x) => x.count > 0);
  const underAgeShare = ageAnswered
    ? (ageBandCount.get('under45') ?? 0) / ageAnswered
    : 0;

  return {
    totals,
    downloadStores,
    completionRate: totals.start ? totals.complete / totals.start : 0,
    downloadRate: totals.complete ? totals.download / totals.complete : 0,
    typeDistribution,
    bySource,
    genderDistribution,
    comfortDistribution,
    femaleShare,
    ageBandDistribution,
    ageAnswered,
    underAgeShare,
    daily,
    recent,
    sessionFunnel,
    downloadInsight,
    sessions,
    capped: snap.size >= CAP,
  };
}

// ─── 티타임 가격 스모크 테스트 ─────────────────────────────────────────
// 마케팅 웹 /titatime 방문자를 가격 암(free/9900/19000)에 랜덤 배정하고
// "이 자리 신청하기" 클릭(=지불 의사의 행동 신호)을 backend가
// `titatime_events`에 적재한다. 여기서 암별 view→apply 전환을 집계 —
// "45+가 유료 티타임에 신청할까"를 인터뷰가 아니라 행동으로 읽는 실험.

export interface TitatimeStats {
  totals: { view: number; apply: number; download: number };
  byArm: {
    arm: string;
    views: number;
    applies: number;
    downloads: number;
    applyRate: number; // applies / views
  }[];
  byDistrict: { district: string; applies: number }[];
  recent: {
    createdAt?: Date;
    phase: string;
    arm: string | null;
    district: string | null;
    source: string | null;
  }[];
  capped: boolean;
}

export const TITATIME_ARM_LABELS: Record<string, string> = {
  free: '무료 (첫 모임)', '9900': '9,900원', '19000': '19,000원',
};

export async function getTitatimeStats(): Promise<TitatimeStats> {
  const CAP = 2000;
  const snap = await getDocs(
    query(collection(db, 'titatime_events'), orderBy('createdAt', 'desc'), limit(CAP))
  );

  const totals = { view: 0, apply: 0, download: 0 };
  const armMap = new Map<string, { views: number; applies: number; downloads: number }>();
  const districtCount = new Map<string, number>();
  const recent: TitatimeStats['recent'] = [];

  snap.forEach((d) => {
    const data = d.data() as DocumentData;
    const phase = String(data.phase ?? '');
    if (phase in totals) totals[phase as keyof typeof totals] += 1;

    const arm = (data.priceArm ?? null) as string | null;
    const district = (data.district ?? null) as string | null;
    const source = (data.source ?? null) as string | null;
    const createdAt = toDate(data.createdAt);

    if (arm) {
      const row = armMap.get(arm) ?? { views: 0, applies: 0, downloads: 0 };
      if (phase === 'view') row.views += 1;
      else if (phase === 'apply') row.applies += 1;
      else if (phase === 'download') row.downloads += 1;
      armMap.set(arm, row);
    }
    if (phase === 'apply' && district) {
      districtCount.set(district, (districtCount.get(district) ?? 0) + 1);
    }
    if (recent.length < 40) {
      recent.push({ createdAt, phase, arm, district, source });
    }
  });

  const byArm = [...armMap.entries()]
    .map(([arm, v]) => ({
      ...v,
      arm,
      applyRate: v.views > 0 ? v.applies / v.views : 0,
    }))
    // 무료 → 저가 → 고가 순으로 고정 (지불의사 계단이 한눈에 보이게)
    .sort((a, b) => {
      const order = ['free', '9900', '19000'];
      const ia = order.indexOf(a.arm);
      const ib = order.indexOf(b.arm);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  const byDistrict = [...districtCount.entries()]
    .map(([district, applies]) => ({ district, applies }))
    .sort((a, b) => b.applies - a.applies);

  return { totals, byArm, byDistrict, recent, capped: snap.size >= CAP };
}

// ── 자동 결모임 — 자리표 수요 · 제안 성사 현황 ─────────────────────────────
// 데이터: users/*/gyeol_moim_tickets (collectionGroup, 어드민 read 룰) +
// gyeol_moim_proposals (backend /moim/assemble이 생성, Cloud Function이
// 수락 집계·방 생성). 성립 안 되는 만남 자리표는 그대로 동네 수요 지도.

export interface MoimStats {
  tickets: {
    total: number;
    active: number;
    paused: number;
    chat: number; // active 중 대화 자리
    meet: number; // active 중 만나는 자리
    thisWeek: number; // active 중 '이번 주 안엔'
  };
  meetDemand: { district: string; count: number; couple: number }[];
  topicDemand: { topic: string; count: number }[];
  proposals: {
    total: number;
    proposed: number;
    roomCreated: number;
    expired: number;
    notFormed: number;
    inviteAcceptRate: number | null; // 응답 슬롯 중 수락 비율
    responseRate: number | null; // 초대 슬롯 중 응답 비율
    avgMinPair: number | null; // 방 생성된 제안의 평균 minPair (캘리브레이션)
    roomsAlive: number; // 방 생성 중 멤버가 실제로 대화한 방 (시스템 메시지 외)
    roomsSilent: number; // 방 생성됐지만 아무도 말 안 한 '빈 방'
  };
  recentProposals: {
    createdAt: Date | null;
    type: string;
    district: string | null;
    members: number;
    memberNames: string[]; // 자동 조립된 조합 — 누가 묶였나 (파운더가 눈으로 검토)
    accepted: number;
    responded: number;
    status: string;
    minPair: number | null;
    // 방이 생성된 제안(room_created)의 대화 진행 상황:
    conversationId: string | null;
    memberMsgs: number | null; // 시스템 메시지 제외, 멤버가 실제로 보낸 메시지 수
    lastMessageAt: Date | null; // 방의 마지막 활동
    alive: boolean | null; // 멤버가 한 마디라도 했으면 true (빈 방 아님)
  }[];
  // 최근 등록된 자리표 — 누가·뭘·언제 (등록자 이름/uid 포함)
  recentTickets: {
    uid: string;
    displayName: string;
    type: string; // 'chat' | 'meet'
    active: boolean;
    party: string | null; // meet만: solo/couple
    district: string | null;
    timeSlots: string[];
    topics: string[];
    urgency: string;
    gender: string;
    createdAt: Date | null;
  }[];
  capped: boolean;
}

export async function getMoimStats(): Promise<MoimStats> {
  const CAP = 2000;

  // 리뷰어·관리자 계정의 테스트 자리표는 실제 수요가 아니므로 집계에서 제외.
  // (백엔드 /moim/assemble도 동일하게 조립 대상에서 뺀다.)
  const excludedUids = new Set<string>();
  try {
    const [revSnap, admSnap] = await Promise.all([
      getDocs(query(collection(db, 'users'), where('isReviewerAccount', '==', true))),
      getDocs(query(collection(db, 'users'), where('isAdmin', '==', true))),
    ]);
    revSnap.forEach((d) => excludedUids.add(d.id));
    admSnap.forEach((d) => excludedUids.add(d.id));
  } catch {
    /* 조회 실패 시 제외 없이 진행 — 통계가 비는 것보다 낫다 */
  }

  const ticketSnap = await getDocs(
    query(collectionGroup(db, 'gyeol_moim_tickets'), limit(CAP))
  );
  // 자리표 문서 경로: users/{uid}/gyeol_moim_tickets/{id} → 부모의 부모가 등록자.
  // 1단계: 전부 수집만 하고 집계는 미룬다 (등록자가 아직 유효한 회원인지
  // 확인한 뒤에 센다 — 탈퇴하면 유저 문서가 삭제돼 자리표가 '고아'로 남는다).
  const ticketRows: {
    uid: string;
    data: DocumentData;
    createdAt: Date | null;
  }[] = [];
  ticketSnap.forEach((d) => {
    const t = d.data() as DocumentData;
    const uid = d.ref.parent.parent?.id ?? '(알 수 없음)';
    if (excludedUids.has(uid)) return; // 리뷰어·관리자 테스트 자리표 제외
    ticketRows.push({ uid, data: t, createdAt: toDate(t.createdAt) ?? null });
  });

  // 등록자 문서를 한 번에 조회 — 탈퇴(문서 삭제=고아)·isDeleted·정지 계정의
  // 자리표를 통계·편성에서 제외한다. 이름도 여기서 함께 얻어 재사용한다.
  const BAD_STATUS = new Set([
    'suspended', 'suspended_pending_review', 'restricted', 'blocked',
    'locked', 'shadow_ban', 'shadow_banned', 'blacklisted',
  ]);
  const ownerInfo = new Map<string, { valid: boolean; name: string; gender: string }>();
  await Promise.all(
    [...new Set(ticketRows.map((r) => r.uid))].map(async (uid) => {
      if (uid === '(알 수 없음)') {
        ownerInfo.set(uid, { valid: false, name: '(알 수 없음)', gender: '' });
        return;
      }
      try {
        const u = await getDoc(doc(db, 'users', uid));
        const data = u.data();
        const valid =
          u.exists() &&
          data?.isDeleted !== true &&
          !BAD_STATUS.has((data?.accountStatus as string) ?? '');
        ownerInfo.set(uid, {
          valid,
          name: (data?.displayName as string) || '(탈퇴한 회원)',
          gender: (data?.gender as string) ?? '',
        });
      } catch {
        ownerInfo.set(uid, { valid: false, name: '(조회 실패)', gender: '' });
      }
    }),
  );

  // 2단계: 유효한 등록자의 자리표만 집계 (탈퇴·삭제·정지 제외).
  // 장 수가 아니라 사람 수를 센다.
  //
  // 한 분이 자리표를 여러 장 낼 수 있다(안동순님은 도봉구로 세 장). 장을 세면
  // 도봉이 4명으로 보이는데 실제로는 두 분이었다 — 그 숫자를 보고 자리를 열면
  // 최소 인원을 못 채운다(2026-08-22).
  //
  // 다만 한 분이 동네 두 곳에 낸 것(수원시+서초구)은 둘 다 센다. 어느 쪽이든
  // 나오실 수 있다는 뜻이라 동네별 수요로는 각각 맞다.
  const tickets = { total: 0, active: 0, paused: 0, chat: 0, meet: 0, thisWeek: 0 };
  const districtCount = new Map<string, { count: number; couple: number }>();
  const topicCount = new Map<string, number>();
  const validRows = ticketRows.filter((r) => ownerInfo.get(r.uid)?.valid);

  const activePeople = new Set<string>();
  const pausedPeople = new Set<string>();
  const chatPeople = new Set<string>();
  const meetPeople = new Set<string>();
  const thisWeekPeople = new Set<string>();
  const districtPeople = new Map<string, { who: Set<string>; couple: Set<string> }>();
  const topicPeople = new Map<string, Set<string>>();

  for (const r of validRows) {
    const t = r.data;
    tickets.total += 1; // 장 수는 그대로 — "전체 N장" 힌트에 쓴다
    if (t.active !== true) {
      pausedPeople.add(r.uid);
      continue;
    }
    activePeople.add(r.uid);
    if (t.type === 'meet') {
      meetPeople.add(r.uid);
      const district = String(t.district ?? '(동네 미설정)');
      const row = districtPeople.get(district) ??
        { who: new Set<string>(), couple: new Set<string>() };
      row.who.add(r.uid);
      if (t.party === 'couple') row.couple.add(r.uid);
      districtPeople.set(district, row);
    } else {
      chatPeople.add(r.uid);
    }
    if (t.urgency === 'this_week') thisWeekPeople.add(r.uid);
    for (const topic of (t.topics as string[] | undefined) ?? []) {
      const set = topicPeople.get(topic) ?? new Set<string>();
      set.add(r.uid);
      topicPeople.set(topic, set);
    }
  }

  tickets.active = activePeople.size;
  // 대기 중인 자리표가 하나도 없는 분만 '쉬는 중'으로 센다 — 한 장 쉬고
  // 한 장 열어둔 분을 양쪽에 세면 합이 안 맞는다.
  tickets.paused = [...pausedPeople].filter((u) => !activePeople.has(u)).length;
  tickets.chat = chatPeople.size;
  tickets.meet = meetPeople.size;
  tickets.thisWeek = thisWeekPeople.size;
  for (const [k, v] of districtPeople) {
    districtCount.set(k, { count: v.who.size, couple: v.couple.size });
  }
  for (const [k, v] of topicPeople) topicCount.set(k, v.size);

  // 최근 등록순 상위 40장 (유효 자리표만).
  validRows.sort(
    (a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0),
  );
  // 같은 분이 같은 동네로 여러 장 낸 것은 최신 한 장만 남긴다. 목록에 같은
  // 이름이 세 번 뜨면 사람이 많아 보인다.
  const seenKey = new Set<string>();
  const dedupedRows = validRows.filter((r) => {
    const key = `${r.uid}|${r.data.type ?? ''}|${r.data.district ?? ''}`;
    if (seenKey.has(key)) return false;
    seenKey.add(key);
    return true;
  });
  const recentTickets: MoimStats['recentTickets'] = dedupedRows.slice(0, 40).map((r) => {
    const t = r.data;
    return {
      uid: r.uid,
      displayName: ownerInfo.get(r.uid)?.name ?? '(이름 없음)',
      type: String(t.type ?? 'chat'),
      active: t.active === true,
      party: (t.party as string | null) ?? null,
      district: (t.districtName as string | null) ?? (t.district as string | null) ?? null,
      timeSlots: (t.timeSlots as string[] | undefined) ?? [],
      topics: (t.topics as string[] | undefined) ?? [],
      urgency: String(t.urgency ?? 'anytime'),
      gender: ownerInfo.get(r.uid)?.gender ?? '',
      createdAt: r.createdAt,
    };
  });

  const proposalSnap = await getDocs(
    query(collection(db, 'gyeol_moim_proposals'), orderBy('createdAt', 'desc'), limit(CAP))
  );
  const proposals = {
    total: 0, proposed: 0, roomCreated: 0, expired: 0, notFormed: 0,
    inviteAcceptRate: null as number | null,
    responseRate: null as number | null,
    avgMinPair: null as number | null,
    roomsAlive: 0,
    roomsSilent: 0,
  };
  // 방 생성된 제안의 conversationId 전부 수집 — 아래에서 방마다 '실제 대화가
  // 오갔는지(빈 방인지)' 확인한다. 결의 성패는 방 생성이 아니라 '대화 시작'이다.
  const allRoomConvIds: string[] = [];
  let slots = 0;
  let responded = 0;
  let accepted = 0;
  let minPairSum = 0;
  let minPairN = 0;
  const recentProposals: MoimStats['recentProposals'] = [];
  const recentMemberUids: string[][] = []; // recentProposals와 인덱스 정렬
  proposalSnap.forEach((d) => {
    const p = d.data() as DocumentData;
    proposals.total += 1;
    const status = String(p.status ?? 'proposed');
    if (status === 'proposed') proposals.proposed += 1;
    else if (status === 'room_created') proposals.roomCreated += 1;
    else if (status === 'expired') proposals.expired += 1;
    else if (status === 'not_formed') proposals.notFormed += 1;

    const members = (p.members as string[] | undefined) ?? [];
    const accepts = (p.accepts as Record<string, boolean> | undefined) ?? {};
    const respondedHere = Object.keys(accepts).length;
    const acceptedHere = Object.values(accepts).filter((v) => v === true).length;
    slots += members.length;
    responded += respondedHere;
    accepted += acceptedHere;

    const minPair = typeof p.scores?.minPair === 'number' ? p.scores.minPair : null;
    if (status === 'room_created' && minPair !== null) {
      minPairSum += minPair;
      minPairN += 1;
    }
    const convId =
      status === 'room_created' ? ((p.conversationId as string | undefined) ?? null) : null;
    if (convId) allRoomConvIds.push(convId);
    if (recentProposals.length < 40) {
      recentMemberUids.push(members);
      recentProposals.push({
        createdAt: toDate(p.createdAt) ?? null,
        type: String(p.type ?? 'chat'),
        district: (p.district as string | null) ?? null,
        members: members.length,
        memberNames: [], // 아래에서 이름 해석
        accepted: acceptedHere,
        responded: respondedHere,
        status,
        minPair,
        conversationId: convId,
        memberMsgs: null, // 아래에서 방 상태 해석
        lastMessageAt: null,
        alive: null,
      });
    }
  });
  proposals.responseRate = slots > 0 ? responded / slots : null;
  proposals.inviteAcceptRate = responded > 0 ? accepted / responded : null;
  proposals.avgMinPair = minPairN > 0 ? minPairSum / minPairN : null;

  // 제안 멤버 이름 해석 — 자동 조립된 조합을 파운더가 눈으로 검토할 수 있게.
  // 자리표 등록자(ownerInfo) 이름을 재사용하고, 빠진 uid만 추가 조회한다.
  const nameOf = new Map<string, string>();
  ownerInfo.forEach((v, k) => nameOf.set(k, v.name));
  const missingMemberUids = [
    ...new Set(recentMemberUids.flat().filter((u) => !nameOf.has(u))),
  ];
  await Promise.all(
    missingMemberUids.map(async (uid) => {
      try {
        const u = await getDoc(doc(db, 'users', uid));
        nameOf.set(uid, (u.data()?.displayName as string) || '(탈퇴한 회원)');
      } catch {
        nameOf.set(uid, '(조회 실패)');
      }
    }),
  );
  recentProposals.forEach((p, i) => {
    p.memberNames = recentMemberUids[i].map((u) => nameOf.get(u) ?? '(?)');
  });

  // 방 생성된 제안의 '대화 진행 상황' — 방마다 시스템 메시지(senderId "")를 뺀
  // 멤버 실제 발화 수를 세어 '살아난 방'과 '빈 방'을 가른다. 결의 목표는 방 생성이
  // 아니라 대화다: 방만 열리고 아무도 말 안 하면 실패로 본다("빈 방 사망").
  const convHealth = new Map<string, { memberMsgs: number; lastMessageAt: Date | null }>();
  await Promise.all(
    [...new Set(allRoomConvIds)].map(async (cid) => {
      try {
        const [cs, cnt] = await Promise.all([
          getDoc(doc(db, 'conversations', cid)),
          getCountFromServer(
            query(collection(db, 'conversations', cid, 'messages'), where('senderId', '!=', '')),
          ),
        ]);
        convHealth.set(cid, {
          memberMsgs: cnt.data().count,
          lastMessageAt: toDate(cs.data()?.lastMessageAt) ?? null,
        });
      } catch {
        convHealth.set(cid, { memberMsgs: 0, lastMessageAt: null });
      }
    }),
  );
  for (const cid of allRoomConvIds) {
    if ((convHealth.get(cid)?.memberMsgs ?? 0) > 0) proposals.roomsAlive += 1;
    else proposals.roomsSilent += 1;
  }
  recentProposals.forEach((p) => {
    if (!p.conversationId) return;
    const h = convHealth.get(p.conversationId);
    if (!h) return;
    p.memberMsgs = h.memberMsgs;
    p.lastMessageAt = h.lastMessageAt;
    p.alive = h.memberMsgs > 0;
  });

  const meetDemand = [...districtCount.entries()]
    .map(([district, v]) => ({ district, ...v }))
    .sort((a, b) => b.count - a.count);
  const topicDemand = [...topicCount.entries()]
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count);

  return {
    tickets,
    meetDemand,
    topicDemand,
    proposals,
    recentProposals,
    recentTickets,
    capped: ticketSnap.size >= CAP || proposalSnap.size >= CAP,
  };
}

// ── 전체 게시물(어드민) ──────────────────────────────────────────────────────
// users/{uid}/posts·circles/{cid}/posts·루트 posts 를 collectionGroup으로 한 번에.
export interface AdminPost {
  postId: string;
  /** 문서 전체 경로 — 티타픽 토글이 이 경로로 update 한다. */
  path: string;
  titaPick: boolean;
  authorUid: string;
  authorName: string;
  region: string | null; // 작성자 프로필의 동네(시·군·구) — 게시물엔 지역이 없다
  source: 'feed' | 'circle';
  content: string;
  imageUrl: string | null;
  likes: number;
  comments: number;
  /** 상세를 연 고유 회원 수 (앱 3.1.35+부터 집계). */
  views: number;
  createdAt: Date | null;
}

/**
 * 티타픽 켜고 끄기 — 회원 글 중 티타가 고른 글에 표시를 단다.
 * 앱 카드에 '티타픽' 필이 뜬다. 룰이 titaPick·updatedAt만 허용하므로
 * 내용은 건드릴 수 없다(픽은 추천이지 편집이 아니다).
 */
export async function setTitaPick(path: string, on: boolean): Promise<void> {
  await updateDoc(doc(db, path), {
    titaPick: on,
    updatedAt: serverTimestamp(),
  });
}

export async function getAllPosts(max = 300): Promise<AdminPost[]> {
  const snap = await getDocs(
    query(collectionGroup(db, 'posts'), orderBy('createdAt', 'desc'), limit(max)),
  );
  const raw = snap.docs.map((d) => {
    const p = d.data() as DocumentData;
    // 작성자: 게시물의 userId/authorId 우선(루트·서클 글), 없으면 부모 경로의
    // uid(users/{uid}/posts). 부모의 부모가 'circles'면 서클 글로 표시.
    const parentParent = d.ref.parent.parent;
    const authorUid =
      (p.userId as string) || (p.authorId as string) || parentParent?.id || '(알 수 없음)';
    const source: 'feed' | 'circle' =
      parentParent?.parent?.id === 'circles' ? 'circle' : 'feed';
    return { d, p, authorUid, source };
  });

  const uids = [...new Set(raw.map((r) => r.authorUid))];
  const info = new Map<string, { name: string; region: string | null }>();
  await Promise.all(
    uids.map(async (uid) => {
      if (uid === '(알 수 없음)') {
        info.set(uid, { name: '(알 수 없음)', region: null });
        return;
      }
      try {
        const u = await getDoc(doc(db, 'users', uid));
        const dd = u.data();
        const region =
          (dd?.district as string) || (dd?.city as string) || (dd?.region as string) || null;
        info.set(uid, { name: (dd?.displayName as string) || '(탈퇴한 회원)', region });
      } catch {
        info.set(uid, { name: '(조회 실패)', region: null });
      }
    }),
  );

  return raw.map(({ d, p, authorUid, source }) => {
    const likedBy = p.likedBy as string[] | undefined;
    const likes =
      typeof p.likes === 'number' ? p.likes : typeof p.likeCount === 'number' ? p.likeCount : likedBy?.length ?? 0;
    const comments =
      typeof p.comments === 'number'
        ? p.comments
        : typeof p.commentCount === 'number'
          ? p.commentCount
          : 0;
    return {
      postId: d.id,
      path: d.ref.path,
      titaPick: p.titaPick === true,
      authorUid,
      authorName: info.get(authorUid)?.name ?? '(?)',
      region: info.get(authorUid)?.region ?? null,
      source,
      content: (p.content as string) ?? '',
      imageUrl: (p.imageUrl as string) ?? (p.image as string) ?? null,
      likes,
      comments,
      views: typeof p.views === 'number' ? p.views : 0,
      createdAt: toDate(p.createdAt) ?? null,
    };
  });
}

// ── 그룹 티타임 방 목록(어드민, 메타데이터 전용) ──────────────────────────────
// 대화 '내용'이 아니라 활동 메타데이터(누가 몇 개 보냈나·읽음 여부·마지막 열람/대화
// 시각)만 본다. 내용을 안 읽으므로 열람 감사로그를 남기지 않는다. 수동 생성한 방도
// 여기 다 뜬다(제안 없이 만든 방은 결모임 '제안' 리스트엔 안 보이므로).
export interface MoimRoomMember {
  uid: string;
  name: string;
  spoke: number; // 이 방에서 보낸 메시지 수(내용은 안 읽고 카운트만)
  unread: number | null;
}
export interface AdminMoimRoom {
  conversationId: string;
  groupName: string;
  members: MoimRoomMember[];
  memberMsgTotal: number;
  createdAt: Date | null;
  lastMessageAt: Date | null;
  lastReadAt: Date | null; // 전역(누구인지는 모름) — '누군가 마지막으로 연 시각'
}

export async function getMoimRooms(max = 30): Promise<AdminMoimRoom[]> {
  // conversationType=='group' 단일 필드 쿼리(자동 인덱스). 정렬은 클라에서.
  const snap = await getDocs(
    query(collection(db, 'conversations'), where('conversationType', '==', 'group'), limit(200)),
  );
  const rows = snap.docs.map((d) => ({ id: d.id, c: d.data() as DocumentData }));
  rows.sort(
    (a, b) => (toDate(b.c.lastMessageAt)?.getTime() ?? 0) - (toDate(a.c.lastMessageAt)?.getTime() ?? 0),
  );
  const top = rows.slice(0, max);

  const allUids = [...new Set(top.flatMap((r) => (r.c.participants as string[]) ?? []))];
  const nameMap = new Map<string, string>();
  await Promise.all(
    allUids.map(async (uid) => {
      try {
        const u = await getDoc(doc(db, 'users', uid));
        nameMap.set(uid, (u.data()?.displayName as string) || '(탈퇴한 회원)');
      } catch {
        nameMap.set(uid, '(조회 실패)');
      }
    }),
  );

  return Promise.all(
    top.map(async ({ id, c }) => {
      const participants = (c.participants as string[]) ?? [];
      const unreadCounts = (c.unreadCounts as Record<string, number>) ?? {};
      const members = await Promise.all(
        participants.map(async (uid) => {
          let spoke = 0;
          try {
            // getCountFromServer = 서버 집계, 메시지 '내용'을 가져오지 않는다(메타데이터만).
            const cnt = await getCountFromServer(
              query(collection(db, 'conversations', id, 'messages'), where('senderId', '==', uid)),
            );
            spoke = cnt.data().count;
          } catch {
            /* 카운트 실패 시 0 */
          }
          return {
            uid,
            name: nameMap.get(uid) ?? '(?)',
            spoke,
            unread: typeof unreadCounts[uid] === 'number' ? unreadCounts[uid] : null,
          };
        }),
      );
      return {
        conversationId: id,
        groupName: (c.metadata?.groupName as string) || '결 그룹방',
        members,
        memberMsgTotal: members.reduce((s, m) => s + m.spoke, 0),
        createdAt: toDate(c.createdAt) ?? null,
        lastMessageAt: toDate(c.lastMessageAt) ?? null,
        lastReadAt: toDate(c.lastReadAt) ?? null,
      };
    }),
  );
}

// ─── 광고 → 가입 연결 (시간 대조) ────────────────────────────────────────────
//
// 스토어를 거치면 광고 정보가 끊긴다. 앱은 "이 사람이 어느 소재를 보고 왔는지"를
// 모른 채 가입만 받는다. 제대로 이으려면 설치 어트리뷰션 SDK가 필요한데,
// 하루 가입이 한 자릿수인 지금 규모엔 과하다.
//
// 대신 시간으로 잇는다. '앱 받기' 클릭에는 캠페인·소재·활동·지역이 다 실려
// 있고, 그 직후 몇 분 안에 가입이 찍힌다. 하루 가입이 6명 수준이라 겹칠 일이
// 거의 없어 이 방식이 실제로 잘 맞는다.
//
// 한계는 화면에 적는다 — 스토어에서 바로 안 받고 나중에 받은 사람은 못 잡고,
// 같은 플랫폼에서 클릭이 몰리면 엉뚱하게 붙을 수 있다.
export interface AdAttributionRow {
  signupAt: Date;
  platform: string;
  campaign: string;
  content: string;
  source: string;
  variant: string;
  activity: string | null;
  district: string | null;
  gapMin: number;
}

export interface AdAttribution {
  windowMin: number;
  rows: AdAttributionRow[];
  /** 소재별 가입 수 — 다운로드가 아니라 '실제 가입'까지 본다. */
  byCreative: {
    key: string; campaign: string; content: string; source: string;
    downloads: number; signups: number;
  }[];
  signupsTotal: number;
  matched: number;
}

/** 가입 시각과 '앱 받기' 클릭을 시간으로 잇는다. */
export async function getAdAttribution(days = 14): Promise<AdAttribution> {
  const WINDOW_MIN = 30;
  const since = new Date(Date.now() - days * 24 * 3600_000);

  const evCol = collection(db, 'needs_survey_events');
  const [dl1, dl2] = await Promise.all([
    getDocs(query(evCol, where('phase', '==', 'download'))),
    getDocs(query(evCol, where('phase', '==', 'skip_download'))),
  ]);
  type Click = {
    at: number; store: string; campaign: string; content: string;
    source: string; variant: string; activity: string | null;
    district: string | null; taken: boolean;
  };
  const clicks: Click[] = [];
  [...dl1.docs, ...dl2.docs].forEach((d) => {
    const x = d.data() as DocumentData;
    const at = toDate(x.createdAt)?.getTime();
    if (!at || at < since.getTime()) return;
    const str = (v: unknown, fb = '') =>
      (typeof v === 'string' && v.trim() ? v.trim() : fb);
    clicks.push({
      at,
      store: str(x.store, '?'),
      campaign: str(x.campaign, '(태그 이전)'),
      content: str(x.content),
      source: str(x.source, '(없음)'),
      variant: str(x.variant, 'needs'),
      activity: str(x.activity) || null,
      district: str(x.district) || null,
      taken: false,
    });
  });
  clicks.sort((a, b) => a.at - b.at);

  const users = await getDocs(
    query(collection(db, 'users'), where('createdAt', '>=', since)),
  );
  type Signup = { at: number; platform: string };
  const signups: Signup[] = [];
  users.forEach((d) => {
    const x = d.data() as DocumentData;
    const at = toDate(x.createdAt)?.getTime();
    if (!at) return;
    const s = JSON.stringify(x.device ?? x.appAgent ?? '').toLowerCase();
    const platform = /ios|iphone|ipad/.test(s)
      ? 'ios'
      : /android/.test(s)
        ? 'android'
        : '?';
    signups.push({ at, platform });
  });
  signups.sort((a, b) => a.at - b.at);

  // 가입마다 '바로 앞의 아직 안 쓰인 클릭' 하나를 가져간다. 같은 클릭을 두
  // 가입이 나눠 갖지 않게 taken으로 막는다.
  const rows: AdAttributionRow[] = [];
  signups.forEach((s) => {
    let best: Click | null = null;
    for (const c of clicks) {
      if (c.taken) continue;
      if (c.at > s.at) break;
      if (s.at - c.at > WINDOW_MIN * 60_000) continue;
      // 플랫폼이 어긋나면 다른 사람이다. 앱이 기기 정보를 못 남긴 경우(?)만
      // 예외로 둔다 — 그때는 시간만 보고 잇는다.
      if (s.platform !== '?' && c.store !== '?' && c.store !== s.platform) continue;
      best = c; // 더 가까운 클릭이 뒤에 있을 수 있으니 계속 본다
    }
    if (!best) return;
    best.taken = true;
    rows.push({
      signupAt: new Date(s.at),
      platform: s.platform,
      campaign: best.campaign,
      content: best.content,
      source: best.source,
      variant: best.variant,
      activity: best.activity,
      district: best.district,
      gapMin: Math.round((s.at - best.at) / 60_000),
    });
  });
  rows.sort((a, b) => b.signupAt.getTime() - a.signupAt.getTime());

  const cmap = new Map<string, AdAttribution['byCreative'][number]>();
  const keyOf = (c: { source: string; campaign: string; content: string }) =>
    [c.source, c.campaign, c.content].join(' ');
  clicks.forEach((c) => {
    const k = keyOf(c);
    let r = cmap.get(k);
    if (!r) {
      r = { key: k, campaign: c.campaign, content: c.content, source: c.source,
        downloads: 0, signups: 0 };
      cmap.set(k, r);
    }
    r.downloads += 1;
  });
  rows.forEach((r) => {
    const rec = cmap.get(keyOf(r));
    if (rec) rec.signups += 1;
  });

  return {
    windowMin: WINDOW_MIN,
    rows: rows.slice(0, 40),
    byCreative: [...cmap.values()].sort((a, b) => b.signups - a.signups || b.downloads - a.downloads),
    signupsTotal: signups.length,
    matched: rows.length,
  };
}

// ── 성장 통계 페이지 (/dashboard/stats) ─────────────────────────────────────

export interface TrendPoint {
  label: string;
  date: Date;
  count: number;
}

export interface RetentionStat {
  kept: number;
  eligible: number;
}

export interface CohortRow {
  cohortLabel: string;
  cohortStart: Date;
  total: number;
  months: Array<{ count: number; pct: number; isPartial: boolean } | null>;
}

export interface StatsPageData {
  total: number;
  today: number;
  d7: number;
  d7prev: number;
  d30: number;
  d30prev: number;
  dailyAvg30: number;
  dau: number;
  wau: number;
  mau: number;
  activeCount: number;
  notifEnabled: number;
  hasInterests: number;
  trend30d: TrendPoint[];
  trend12w: TrendPoint[];
  trend12m: TrendPoint[];
  usersWithoutCreatedAt: number;
  retention: { d1: RetentionStat; d7: RetentionStat; d30: RetentionStat; d90: RetentionStat };
  cohorts: CohortRow[];
}

export async function getStatsPageData(): Promise<StatsPageData> {
  const now = new Date();
  const todayMidnight = new Date(now);
  todayMidnight.setHours(0, 0, 0, 0);
  const ms = (days: number) => days * 86_400_000;

  // Single fetch of all identity-verified users
  const snap = await getDocs(query(collection(db, 'users'), where('identityVerified', '==', true)));

  interface RawUser {
    createdAt: Date | null;
    lastActiveAt: Date | null;
    accountStatus: string | null;
    notificationEnabled: boolean;
    hasInterests: boolean;
  }

  const users: RawUser[] = snap.docs.map((d) => {
    const data = d.data();
    return {
      createdAt: toDate(data.createdAt) ?? null,
      lastActiveAt: toDate(data.lastActiveAt) ?? null,
      accountStatus: data.accountStatus ?? null,
      notificationEnabled: data.notificationEnabled === true,
      hasInterests: Array.isArray(data.interests) && data.interests.length > 0,
    };
  });

  const total = users.length;
  const usersWithoutCreatedAt = users.filter((u) => !u.createdAt).length;

  // ── Growth ─────────────────────────────────────────────────────────────────
  const ago = (days: number) => new Date(now.getTime() - ms(days));
  const countCreated = (from: Date, to?: Date) =>
    users.filter((u) => u.createdAt && u.createdAt >= from && (!to || u.createdAt < to)).length;
  const countActive = (from: Date) =>
    users.filter((u) => u.lastActiveAt && u.lastActiveAt >= from).length;

  const today   = countCreated(todayMidnight);
  const d7      = countCreated(ago(7));
  const d7prev  = countCreated(ago(14), ago(7));
  const d30     = countCreated(ago(30));
  const d30prev = countCreated(ago(60), ago(30));
  const dailyAvg30 = Math.round((d30 / 30) * 10) / 10;

  // ── Active ─────────────────────────────────────────────────────────────────
  const dau = countActive(todayMidnight);
  const wau = countActive(ago(7));
  const mau = countActive(ago(30));

  const activeCount   = users.filter((u) => !u.accountStatus || u.accountStatus === 'active').length;
  const notifEnabled  = users.filter((u) => u.notificationEnabled).length;
  const hasInterests  = users.filter((u) => u.hasInterests).length;

  // ── Trend: daily 30d ───────────────────────────────────────────────────────
  const trend30d: TrendPoint[] = Array.from({ length: 30 }, (_, i) => {
    const dayStart = new Date(todayMidnight.getTime() - (29 - i) * ms(1));
    const dayEnd   = new Date(dayStart.getTime() + ms(1));
    return {
      label: `${dayStart.getMonth() + 1}/${dayStart.getDate()}`,
      date:  dayStart,
      count: countCreated(dayStart, dayEnd),
    };
  });

  // ── Trend: weekly 12w (Monday-start) ──────────────────────────────────────
  const currentMonday = new Date(todayMidnight);
  const dow = currentMonday.getDay();
  currentMonday.setDate(currentMonday.getDate() - (dow === 0 ? 6 : dow - 1));

  const trend12w: TrendPoint[] = Array.from({ length: 12 }, (_, i) => {
    const wStart = new Date(currentMonday.getTime() - (11 - i) * 7 * ms(1));
    const wEnd   = new Date(wStart.getTime() + 7 * ms(1));
    return {
      label: `${wStart.getMonth() + 1}/${wStart.getDate()}~`,
      date:  wStart,
      count: countCreated(wStart, wEnd),
    };
  });

  // ── Trend: monthly 12m ─────────────────────────────────────────────────────
  const trend12m: TrendPoint[] = Array.from({ length: 12 }, (_, i) => {
    const mStart = new Date(now.getFullYear(), now.getMonth() - (11 - i), 1);
    const mEnd   = new Date(mStart.getFullYear(), mStart.getMonth() + 1, 1);
    return {
      label: `${mStart.getMonth() + 1}월`,
      date:  mStart,
      count: countCreated(mStart, mEnd),
    };
  });

  // ── Retention ──────────────────────────────────────────────────────────────
  function retFor(days: number): RetentionStat {
    const cutoff = ago(days);
    const eligible = users.filter((u) => u.createdAt && u.createdAt <= cutoff);
    const kept = eligible.filter(
      (u) => u.lastActiveAt && u.createdAt &&
        u.lastActiveAt.getTime() >= u.createdAt.getTime() + ms(days)
    );
    return { kept: kept.length, eligible: eligible.length };
  }

  const retention = { d1: retFor(1), d7: retFor(7), d30: retFor(30), d90: retFor(90) };

  // ── Cohort retention (last 8 signup months × M0–M5) ───────────────────────
  const cohorts: CohortRow[] = [];
  for (let i = 7; i >= 0; i--) {
    const cStart = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const cEnd   = new Date(cStart.getFullYear(), cStart.getMonth() + 1, 1);
    const cohortUsers = users.filter(
      (u) => u.createdAt && u.createdAt >= cStart && u.createdAt < cEnd
    );
    if (cohortUsers.length === 0) continue;

    const months = Array.from({ length: 6 }, (_, m) => {
      const windowEnd = new Date(cStart.getTime() + (m + 1) * 30 * ms(1));
      const isPartial = windowEnd > now;
      if (m === 0) {
        return { count: cohortUsers.length, pct: 100, isPartial: cEnd > now };
      }
      const eligible = cohortUsers.filter(
        (u) => u.createdAt && now.getTime() >= u.createdAt.getTime() + m * 30 * ms(1)
      );
      if (eligible.length === 0) return null;
      const kept = eligible.filter(
        (u) => u.lastActiveAt && u.createdAt &&
          u.lastActiveAt.getTime() >= u.createdAt.getTime() + m * 30 * ms(1)
      );
      return { count: kept.length, pct: Math.round((kept.length / eligible.length) * 100), isPartial };
    });

    cohorts.push({
      cohortLabel: cStart.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long' }),
      cohortStart: cStart,
      total: cohortUsers.length,
      months,
    });
  }

  return {
    total, today, d7, d7prev, d30, d30prev, dailyAvg30,
    dau, wau, mau, activeCount, notifEnabled, hasInterests,
    trend30d, trend12w, trend12m, usersWithoutCreatedAt,
    retention, cohorts,
  };
}

// ─── 자리 열 준비 — 도시별 ────────────────────────────────────────────────────

/**
 * 도시별로 "지금 자리를 열 수 있는가"를 센다.
 *
 * district_density의 user_count와 다른 수를 센다. 그쪽은 가입한 사람 전부인데,
 * 자리를 신청할 수 있는 건 본인인증을 마친 분들뿐이다. 부산에 스무 명이
 * 있어도 인증한 분이 둘이면 자리는 못 연다.
 *
 * 집계 컬렉션을 새로 만들지 않고 count 집계로 센다 — 시도 17개니 질의가
 * 34번이고, 전체 문서를 읽어 코드에서 세는 것보다 훨씬 싸다. 대신 값은
 * 항상 지금 시점이라 야간 집계를 기다릴 필요가 없다.
 */
export const SEAT_READY_MIN = 4;    // 자리 하나의 최소 정원
export const SEAT_READY_OK = 8;     // 한 자리를 채우고도 여유가 있는 선

/** 수도권은 이미 서울 자리로 닿는다. 따로 열 이유를 세는 표에서 구분한다. */
const METRO_CITIES = ['서울', '경기', '인천'];

const KR_CITIES = [
  '서울', '경기', '인천', '부산', '대구', '광주', '대전', '울산', '세종',
  '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주',
];

export interface CityReadiness {
  city: string;
  verified: number;
  total: number;
  metro: boolean;
}

export interface SeatReadiness {
  cities: CityReadiness[];
  verifiedTotal: number;
  /** 인증은 했는데 도시를 안 적으신 분들. 이 수가 크면 아래 표를 믿을 수 없다. */
  verifiedWithoutCity: number;
  warnings: Array<{ label: string; message: string }>;
}

export async function getSeatReadiness(): Promise<SeatReadiness> {
  const warnings: Array<{ label: string; message: string }> = [];
  const users = collection(db, 'users');

  const rows = await Promise.all(
    KR_CITIES.map(async (city) => {
      const [verified, total] = await Promise.all([
        safeCount(
          query(users, where('city', '==', city), where('identityVerified', '==', true)),
          `${city} 인증`,
          warnings,
        ),
        safeCount(query(users, where('city', '==', city)), `${city} 전체`, warnings),
      ]);
      return { city, verified, total, metro: METRO_CITIES.includes(city) };
    }),
  );

  const verifiedTotal = await safeCount(
    query(users, where('identityVerified', '==', true)),
    '인증 전체',
    warnings,
  );

  const counted = rows.reduce((n, r) => n + r.verified, 0);
  return {
    cities: rows.sort((a, b) => b.verified - a.verified),
    verifiedTotal,
    verifiedWithoutCity: Math.max(0, verifiedTotal - counted),
    warnings,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 갈 곳 탭 (2026-09-24)
//
// 서울시 공공데이터에서 매일 긁어오는 `culture_events`와, 그 화면의 퍼널
// `outing_funnel`. 앱은 GA4에도 같은 이벤트를 보내지만 여기에도 남긴다 —
// 2026-09-19에 "이야기 탭이 안 쓰인다"를 확인하려다 화면 조회가 GA4에만
// 있어서 아무것도 못 뽑았다. 우리가 직접 읽을 수 있는 자리가 있어야 한다.
// ─────────────────────────────────────────────────────────────────────────────

export interface OutingFunnelRow {
  phase: string;
  uid: string;
  eventId?: string;
  chip?: string;
  district?: string;
  category?: string;
  kind?: string;
  free_only?: number;
  is_free?: number;
  acted?: number;
  results?: number;
  visible?: number;
  when?: string;
  who?: string;
  createdAt?: Date;
}

export async function getOutingFunnel(days = 14): Promise<OutingFunnelRow[]> {
  const since = Date.now() - days * 86400000;
  const snap = await getDocs(collection(db, 'outing_funnel'));
  const out: OutingFunnelRow[] = [];
  snap.forEach((d) => {
    const x = d.data() as Record<string, unknown>;
    const ts = x.createdAt as { toDate?: () => Date } | undefined;
    const at = ts?.toDate ? ts.toDate() : undefined;
    if (!at || at.getTime() < since) return;
    out.push({ ...(x as unknown as OutingFunnelRow), createdAt: at });
  });
  return out;
}

export interface CultureEventRow {
  id: string;
  kind: string;
  title: string;
  category: string;
  district: string;
  place: string;
  dateLabel: string;
  isFree: boolean;
  target: string;
  linkUrl: string;
  endAt?: Date;
  updatedAt?: Date;
}

export async function getCultureEvents(): Promise<CultureEventRow[]> {
  const snap = await getDocs(collection(db, 'culture_events'));
  const out: CultureEventRow[] = [];
  snap.forEach((d) => {
    const x = d.data() as Record<string, unknown>;
    const end = x.endAt as { toDate?: () => Date } | undefined;
    const upd = x.updatedAt as { toDate?: () => Date } | undefined;
    out.push({
      id: d.id,
      kind: (x.kind as string) ?? 'event',
      title: (x.title as string) ?? '',
      category: (x.category as string) ?? '',
      district: (x.district as string) ?? '',
      place: (x.place as string) ?? '',
      dateLabel: (x.dateLabel as string) ?? '',
      isFree: (x.isFree as boolean) ?? false,
      target: (x.target as string) ?? '',
      linkUrl: (x.linkUrl as string) ?? '',
      endAt: end?.toDate ? end.toDate() : undefined,
      updatedAt: upd?.toDate ? upd.toDate() : undefined,
    });
  });
  return out;
}

// ── 갈 곳: 손 들었는데 아직 안 묶인 분들 ─────────────────────────────
//
// 앱에서는 이유를 안 보여드린다(2026-09-24). "9월 27일이면 나이는 빼고
// 묶어드릴게요"는 우리 규칙 해설이고, "조건 때문에 막혔으니 넓히시겠어요?"는
// 우리가 정한 규칙의 뒷감당을 회원께 떠넘기는 말이다.
//
// 대신 이유는 여기서 우리가 본다. 서버(tryGroupOuting)가 못 묶을 때마다
// 제안 문서에 적어 둔다.
//   alone   아직 그 행사에 다른 분이 없다
//   age     또래를 기다리는 중 — 사흘 뒤 또는 행사 닷새 전에 저절로 풀린다
//   gender  '같은 성별끼리'에 걸렸다 — 이건 안 풀린다, 우리가 봐야 한다
//   time    가고 싶은 시간대가 서로 다르다
export interface OutingHoldRow {
  id: string;
  uid: string;
  userName: string;
  eventId: string;
  eventTitle: string;
  timeSlot: string;
  genderPref: string;
  agePref: string;
  holdReason: string;
  holdCandidates: number;
  holdAgeOpensAt?: Date;
  waitedDays: number;
  createdAt?: Date;
}

export async function getOutingHolds(): Promise<OutingHoldRow[]> {
  const snap = await getDocs(collection(db, 'seat_proposals'));
  const rows: OutingHoldRow[] = [];
  const uids = new Set<string>();
  snap.forEach((d) => {
    const x = d.data() as Record<string, unknown>;
    if (!x.cultureEventId || x.status !== 'pending') return;
    const made = (x.createdAt as { toDate?: () => Date } | undefined)?.toDate?.();
    const opens = (x.holdAgeOpensAt as { toDate?: () => Date } | undefined)?.toDate?.();
    const uid = (x.uid as string) ?? '';
    if (uid) uids.add(uid);
    rows.push({
      id: d.id,
      uid,
      userName: '',
      eventId: (x.cultureEventId as string) ?? '',
      eventTitle: (x.cultureEventTitle as string) ?? '',
      timeSlot: (x.timeSlot as string) ?? '',
      genderPref: (x.genderPref as string) ?? 'any',
      agePref: (x.agePref as string) ?? 'any',
      holdReason: (x.holdReason as string) ?? '',
      holdCandidates: (x.holdCandidates as number) ?? 0,
      holdAgeOpensAt: opens,
      waitedDays: made
        ? Math.floor((Date.now() - made.getTime()) / 86400000)
        : 0,
      createdAt: made,
    });
  });

  // 이름은 한 번에 붙인다. 전체를 훑지 않고 필요한 분만 읽는다.
  const names = new Map<string, string>();
  await Promise.all(
    [...uids].map(async (uid) => {
      try {
        const u = await getDoc(doc(db, 'users', uid));
        const d = u.data() as Record<string, unknown> | undefined;
        names.set(
          uid,
          ((d?.name as string) || (d?.displayName as string) || '').trim()
        );
      } catch {
        /* 못 읽으면 uid로 보여준다 */
      }
    })
  );
  rows.forEach((r) => {
    r.userName = names.get(r.uid) || r.uid.slice(0, 8);
  });

  // 오래 기다리신 분부터. 성별에 걸린 분은 우리가 봐야 하니 맨 위로.
  rows.sort((a, b) => {
    const w = (r: OutingHoldRow) => (r.holdReason === 'gender' ? 1 : 0);
    if (w(a) !== w(b)) return w(b) - w(a);
    return b.waitedDays - a.waitedDays;
  });
  return rows;
}

// ── 갈 곳: 지금 열려 있는 무리 ───────────────────────────────────────
//
// 앱에서는 **자기 또래 무리만** 보인다(culture_events.wantGroups). 그래서
// 대표가 앱을 열어도 자기 나이대 밖의 무리는 안 보이고, "왜 안 떠?"가 된다
// (2026-09-29에 실제로 그랬다 — 1975~1980년생 무리를 1970년생 계정으로
// 찾고 있었다). 관리자에게만 필터를 풀면 대표가 보는 화면과 회원이 보는
// 화면이 갈려 더 헷갈리니, 앱은 그대로 두고 **여기서 전부 본다.**
//
// 무리의 lo~hi는 '여기 더 들어올 수 있는 출생연도'다. 무리 전원과 다섯 살
// 안에 들어야 하니 가장 위 연도 -5 ~ 가장 아래 연도 +5가 된다.
export interface OutingGroupRow {
  eventId: string;
  eventTitle: string;
  dateLabel: string;
  place: string;
  district: string;
  linkUrl: string;
  isFree: boolean;
  daysLeft: number | null;
  /** 받는 출생연도 구간 */
  lo: number;
  hi: number;
  /** 연나이로 환산한 표기 (예: 46~51세) */
  ageLabel: string;
  size: number;
  /** 비어 있지 않으면 그 성별만 들어갈 수 있다 */
  gender: string;
  slot: string;
  members: { name: string; age: number | null; gender: string }[];
  /** 방이 열렸으면 그 id */
  roomId: string | null;
  /** 회원이 한마디라도 했나 — 시작됐으면 새 분을 안 넣는다 */
  roomTalking: boolean;
  /** 이 무리를 볼 수 있는 인증 회원 수 */
  visibleTo: number;
}

const SLOT_KO: Record<string, string> = {
  weekday_day: '주중 낮',
  weekend_day: '주말 낮',
  evening: '저녁',
};

export async function getOutingGroups(): Promise<OutingGroupRow[]> {
  const thisYear = new Date().getFullYear();

  // 1) 무리가 있는 행사만 추린다.
  const evSnap = await getDocs(collection(db, 'culture_events'));
  type Ev = {
    id: string;
    title: string;
    dateLabel: string;
    place: string;
    district: string;
    linkUrl: string;
    isFree: boolean;
    endAt?: Date;
    groups: {
      lo: number;
      hi: number;
      size: number;
      gender: string;
      slot: string;
    }[];
  };
  const events: Ev[] = [];
  const now0 = Date.now();
  evSnap.forEach((d) => {
    const x = d.data() as Record<string, unknown>;
    const groups = (x.wantGroups as Ev['groups'] | undefined) ?? [];
    if (!groups.length) return;
    const end = x.endAt as { toDate?: () => Date } | undefined;
    // ⚠️ 이미 끝난 행사는 안 보여준다(2026-10-05). 인사동 엔틱페어가 어제
    // 끝났는데 'D-0'으로 떠 있어서, 아직 갈 수 있는 줄 알고 88분께 초대를
    // 보낼 뻔했다. 끝난 자리는 할 수 있는 일이 없다.
    if (end?.toDate && end.toDate().getTime() < now0) return;
    events.push({
      id: d.id,
      title: (x.title as string) ?? '',
      dateLabel: (x.dateLabel as string) ?? '',
      place: (x.place as string) ?? '',
      district: (x.district as string) ?? '',
      linkUrl: (x.linkUrl as string) ?? '',
      isFree: (x.isFree as boolean) ?? false,
      endAt: end?.toDate ? end.toDate() : undefined,
      groups,
    });
  });
  if (!events.length) return [];

  // 2) 손 든 분들. 살아 있는 제안만(pending·grouped).
  const propSnap = await getDocs(collection(db, 'seat_proposals'));
  type Prop = { uid: string; eventId: string; roomId: string | null };
  const props: Prop[] = [];
  const uids = new Set<string>();
  propSnap.forEach((d) => {
    const x = d.data() as Record<string, unknown>;
    const st = x.status as string;
    if (st !== 'pending' && st !== 'grouped') return;
    const eventId = x.cultureEventId as string | undefined;
    const uid = x.uid as string | undefined;
    if (!eventId || !uid) return;
    props.push({
      uid,
      eventId,
      roomId: (x.groupRoomId as string) ?? null,
    });
    uids.add(uid);
  });

  // 3) 회원 정보 — 손 든 분 이름과, 각 구간을 볼 수 있는 사람 수.
  const people = new Map<string, { name: string; year: number | null; gender: string }>();
  const allYears: { year: number; gender: string }[] = [];
  const userSnap = await getDocs(collection(db, 'users'));
  userSnap.forEach((d) => {
    const x = d.data() as Record<string, unknown>;
    if (x.isDeleted === true) return;
    const year =
      (x.legalBirthYear as number) ?? (x.yearOfBirth as number) ?? null;
    const gender = (x.gender as string) ?? '';
    if (uids.has(d.id)) {
      people.set(d.id, {
        name:
          ((x.name as string) || (x.displayName as string) || '').trim() ||
          d.id.slice(0, 6),
        year: year && year > 1900 ? year : null,
        gender,
      });
    }
    if (x.identityVerified === true && year && year > 1900) {
      allYears.push({ year, gender });
    }
  });

  // 4) 방에서 회원이 말했는지. 방이 있는 무리만 확인한다.
  const roomIds = [...new Set(props.map((p) => p.roomId).filter(Boolean))] as string[];
  const talking = new Map<string, boolean>();
  await Promise.all(
    roomIds.map(async (rid) => {
      try {
        const ms = await getDocs(
          query(
            collection(db, 'conversations', rid, 'messages'),
            orderBy('sentAt', 'desc'),
            limit(20)
          )
        );
        let spoke = false;
        ms.forEach((m) => {
          const x = m.data() as Record<string, unknown>;
          if (x.isAdminMessage !== true) spoke = true;
        });
        talking.set(rid, spoke);
      } catch {
        talking.set(rid, false);
      }
    })
  );

  // 5) 합친다.
  const rows: OutingGroupRow[] = [];
  const now = Date.now();
  for (const ev of events) {
    const mine = props.filter((p) => p.eventId === ev.id);
    for (const g of ev.groups) {
      // 이 무리에 속한 분들 — 구간 안에 있고 시간대가 같은 분으로 본다.
      const members = mine
        .map((p) => ({ p, u: people.get(p.uid) }))
        .filter(
          (x) => x.u && x.u.year !== null && x.u.year >= g.lo && x.u.year <= g.hi
        )
        .map((x) => ({
          name: x.u!.name,
          age: x.u!.year ? thisYear - x.u!.year : null,
          gender: x.u!.gender,
        }));
      const roomId = mine.find((p) => p.roomId)?.roomId ?? null;
      const visibleTo = allYears.filter(
        (y) =>
          y.year >= g.lo &&
          y.year <= g.hi &&
          (!g.gender || g.gender === y.gender)
      ).length;
      rows.push({
        eventId: ev.id,
        eventTitle: ev.title,
        dateLabel: ev.dateLabel,
        place: ev.place,
        district: ev.district,
        linkUrl: ev.linkUrl,
        isFree: ev.isFree,
        daysLeft: ev.endAt
          ? Math.ceil((ev.endAt.getTime() - now) / 86400000)
          : null,
        lo: g.lo,
        hi: g.hi,
        // 연나이 — 출생연도가 클수록 어리니 hi가 어린 쪽이다.
        ageLabel: `${thisYear - g.hi}~${thisYear - g.lo}세`,
        size: g.size,
        gender: g.gender,
        slot: SLOT_KO[g.slot] ?? g.slot,
        members,
        roomId,
        roomTalking: roomId ? (talking.get(roomId) ?? false) : false,
        visibleTo,
      });
    }
  }

  // 사람이 많이 모인 무리부터, 같으면 날짜가 임박한 것부터.
  rows.sort((a, b) => {
    if (a.size !== b.size) return b.size - a.size;
    return (a.daysLeft ?? 999) - (b.daysLeft ?? 999);
  });
  return rows;
}
