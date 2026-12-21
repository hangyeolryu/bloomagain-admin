// 가입 경로(어디서 알게 되셨어요?) 분류. 앱 쪽
// bloomagain-korea/lib/services/acquisition_channels.dart 를 그대로 옮겼다 —
// 온보딩 선택지·GA4 user property·어드민 집계가 같은 낱말을 쓰게 하려고.
// 값(value)은 GA4에 쌓여 있어 바꾸면 과거 분절이 깨진다. 새로 더하기만 한다.

export interface AcquisitionChannel {
  value: string;
  label: string;
  emoji: string;
}

/** 온보딩에서 고를 수 있는 채널, 화면 순서대로. */
export const ACQUISITION_CHANNELS: readonly AcquisitionChannel[] = [
  { value: 'band', label: '네이버 밴드', emoji: '🟢' },
  { value: 'kakao', label: '카카오톡', emoji: '💬' },
  { value: 'danggeun', label: '당근', emoji: '🥕' },
  { value: 'youtube', label: '유튜브', emoji: '▶️' },
  { value: 'instagram', label: '인스타그램', emoji: '📷' },
  // 2026-12-21 추가 — 구글 디스플레이 광고로 온 분들이 '기타'를 고르던 것을 분리. 앱과 동일.
  { value: 'ad', label: '인터넷 광고 (구글·유튜브)', emoji: '📢' },
  { value: 'search', label: '검색 (네이버·구글)', emoji: '🔍' },
  { value: 'friend', label: '지인 추천', emoji: '🤝' },
  { value: 'offline', label: '오프라인 (강연·모임·전단)', emoji: '📍' },
  { value: 'other', label: '기타', emoji: '✨' },
];

export const ACQUISITION_CHANNEL_OTHER = 'other';

export const ACQUISITION_CHANNEL_LABELS: Record<string, string> = Object.fromEntries(
  ACQUISITION_CHANNELS.map((c) => [c.value, c.label]),
);

// 외부에서 들어오는 날것(UTM source·딥링크 파라미터·스토어 referrer·한글 라벨)을
// 표준 값으로. 앞뒤 공백을 떼고 소문자로 맞춘 뒤 찾는다.
const ALIASES: Record<string, string> = {
  // band
  band: 'band',
  naverband: 'band',
  naver_band: 'band',
  '밴드': 'band',
  '네이버밴드': 'band',
  // danggeun
  danggeun: 'danggeun',
  daangn: 'danggeun',
  karrot: 'danggeun',
  '당근': 'danggeun',
  '당근마켓': 'danggeun',
  // youtube
  youtube: 'youtube',
  yt: 'youtube',
  '유튜브': 'youtube',
  // instagram
  instagram: 'instagram',
  ig: 'instagram',
  insta: 'instagram',
  '인스타': 'instagram',
  '인스타그램': 'instagram',
  // kakao
  kakao: 'kakao',
  kakaotalk: 'kakao',
  kakao_moment: 'kakao',
  kakaomoment: 'kakao',
  moment: 'kakao',
  daum: 'kakao',
  '카카오': 'kakao',
  '카카오톡': 'kakao',
  '카카오모먼트': 'kakao',
  // ad (인터넷 광고 — 구글 디스플레이·유튜브. UTM source/medium 값도 받는다)
  ad: 'ad',
  ads: 'ad',
  cpc: 'ad',
  display: 'ad',
  google_ads: 'ad',
  googleads: 'ad',
  adwords: 'ad',
  '광고': 'ad',
  '인터넷 광고': 'ad',
  '구글 광고': 'ad',
  '유튜브 광고': 'ad',
  // search
  search: 'search',
  naver: 'search',
  google: 'search',
  organic: 'search',
  '검색': 'search',
  // friend / referral / 1:1
  friend: 'friend',
  referral: 'friend',
  invite: 'friend',
  word_of_mouth: 'friend',
  '지인': 'friend',
  '추천': 'friend',
  // offline
  offline: 'offline',
  flyer: 'offline',
  event: 'offline',
  lecture: 'offline',
  seminar: 'offline',
  '오프라인': 'offline',
  '전단': 'offline',
  '강연': 'offline',
  '세미나': 'offline',
};

/**
 * 날것 채널 문자열을 표준 값으로. 비어 있으면 '' (미응답), 아는 별칭이면
 * 그 값, 모르는 값이면 'other'.
 */
export function normalizeAcquisitionChannel(raw: string | null | undefined): string {
  if (raw == null) return '';
  const key = raw.trim().toLowerCase();
  if (!key) return '';
  return ALIASES[key] ?? ACQUISITION_CHANNEL_OTHER;
}
