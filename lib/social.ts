// 인스타·스레드 연결과 스레드 대기열. 전부 socialAdmin 콜러블 하나를 거친다.
// 토큰은 서버에만 있고 여기로 오지 않는다(functions/social.js).
import { getFunctions, httpsCallable } from 'firebase/functions';
import app from './firebase';

export type Platform = 'instagram' | 'threads';
export type PostStatus = 'draft' | 'approved' | 'publishing' | 'published' | 'failed';

export interface SocialAccount {
  label: string;
  configured: boolean;
  connected: boolean;
  username: string | null;
  expiresAt: number | null;
}

export interface ThreadsPost {
  id: string;
  status: PostStatus;
  text: string;
  linkPath: string;
  source: 'seed' | 'ai' | 'manual' | 'blog' | 'event';
  sourceTitle?: string | null;
  publishOn?: string | null; // 올릴 날짜 YYYY-MM-DD(서울). 없으면 순서대로
  reply: string;
  warnings: string[];
  createdAt: number;
  publishedAt: number | null;
  permalink: string | null;
  error: string | null;
  maybePublished: boolean;
  replyStatus: 'sending' | 'done' | 'failed' | null;
  replyError: string | null;
}

export interface PlanItem {
  day: string; // YYYY-MM-DD(서울)
  platform: Platform;
  // auto=목요일에 서울 갈 곳을 자동으로 만든다, draft=날짜는 정했는데 승인 전, empty=올릴 것이 없다
  state: 'scheduled' | 'published' | 'auto' | 'draft' | 'empty';
  title?: string;
  image?: string;
  link?: string | null;
}

export interface SocialOverview {
  plan?: { items: PlanItem[]; instagramError: string | null };
  accounts: Record<Platform, SocialAccount>;
  config: { autoPost: boolean; requireApproval: boolean };
  redirectUri: string;
  linkPaths: string[];
  publishDays?: string[]; // 고를 수 있는 날
  posts: ThreadsPost[];
}

export interface SocialResult {
  overview: SocialOverview;
  url?: string;
  platform?: Platform;
  username?: string;
  made?: number;
  error?: string | null;
  replyError?: string | null;
}

export async function callSocial(action: string, data: Record<string, unknown> = {}): Promise<SocialResult> {
  const fns = getFunctions(app, 'asia-northeast3');
  // 스레드가 글을 준비하는 데 1분까지 걸린다. 기본 70초로는 올라가는 중에 끊긴다.
  const call = httpsCallable<Record<string, unknown>, SocialResult>(fns, 'socialAdmin', { timeout: 300_000 });
  return (await call({ action, ...data })).data;
}

export function errorText(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  if (code === 'functions/internal' || code === 'functions/not-found') {
    return '서버 함수에 연결하지 못했어요. 함수가 배포됐는지 확인해 주세요.';
  }
  return e instanceof Error && e.message ? e.message : '처리하지 못했어요.';
}
