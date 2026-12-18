'use client';

/// 데이터 유지보수 — 정기적으로 사람 손으로 실행하는 정리 작업 모음.
///
/// 두 개의 sweep 작업이 있어요:
///   1. **고아 사용자 게시물** — users/{uid}/posts 의 부모 user doc이 없는 것.
///      앱 "내 주변에서" 피드에서 "탈퇴한 회원"으로 표시되는 잔재.
///   2. **고아 모임 게시물** — circles/{cid}/posts 의 부모 circle doc이 없는 것.
///      모임이 삭제된 뒤 남은 글. 같은 collectionGroup 피드에 섞여 들어옴.
///
/// 두 케이스 모두 정상 경로 (앱 in-app 삭제 + admin 모임 삭제 버튼)는
/// cascade가 들어가 있으니 앞으로는 누적되지 않아요. 이 페이지는 그 이전
/// 데이터 / Firebase Console 직접 삭제 / 구버전 코드의 잔재를 청소합니다.
///
/// 권한: manageUsers (super_admin · admin).

import { useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import {
  sweepOrphanPosts,
  sweepOrphanCirclePosts,
  sweepOrphanTickets,
  sweepOrphanParticipants,
} from '@/lib/firestore';
import Header from '@/components/layout/Header';

function formatDate(d?: Date | null) {
  if (!d) return '-';
  return d.toLocaleString('ko-KR', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function DataMaintenancePage() {
  const { can } = useAuth();

  if (!can('manageUsers')) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
        <div className="text-4xl mb-2">🔒</div>
        <p className="font-semibold text-gray-800">권한이 없어요</p>
        <p className="text-sm text-gray-500 mt-1">
          이 기능은 슈퍼 관리자 · 관리자만 사용할 수 있어요.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Header
        title="데이터 유지보수"
        subtitle="정기적으로 손으로 실행하는 정리 작업. 베타 동안 한 달에 한 번 정도면 충분합니다."
      />

      <SweepSection
        icon="🧹"
        title="고아 사용자 게시물 정리"
        description={
          <>
            작성자(<code>users/&#123;uid&#125;</code>)가 없어진 게시물을
            찾아 영구 삭제합니다. 앱 &quot;내 주변에서&quot; 피드에서{' '}
            <em>탈퇴한 회원</em>으로 표시되는 잔여 데이터의 원인이에요.
          </>
        }
        sampleLabel={(s) => `users/${s.uid}/posts/${s.postId}`}
        runSweep={sweepOrphanPosts}
      />

      <SweepSection
        icon="🌿"
        title="고아 모임 게시물 정리"
        description={
          <>
            삭제된 모임(<code>circles/&#123;cid&#125;</code>)에 남아있는
            게시물과 그 댓글을 영구 삭제합니다. 모임이 사라진 뒤에도
            게시글이 공개 피드에 나타나는 잔재를 청소해요.
          </>
        }
        sampleLabel={(s) => `circles/${s.uid}/posts/${s.postId}`}
        runSweep={sweepOrphanCirclePosts}
      />

      <SweepSection
        icon="🍵"
        title="고아 티타임 자리표 정리"
        description={
          <>
            등록자(<code>users/&#123;uid&#125;</code>)가 탈퇴해 없어진
            티타임 자리표(<code>gyeol_moim_tickets</code>)를 찾아 영구 삭제합니다.
            결모임 대시보드·자동 조립에 <em>탈퇴한 회원</em>으로 남는 잔재예요.
            (이제 탈퇴 시 자동 삭제되니, 이건 이전 잔재 청소용입니다.)
          </>
        }
        sampleLabel={(s) => `users/${s.uid}/gyeol_moim_tickets/${s.ticketId}`}
        runSweep={sweepOrphanTickets}
      />

      {/* 앱 어드민 '도구' 탭에서 옮겨 온 것(2026-12-18). 지우는 게 아니라
          목록에서 ID를 빼고 수를 맞추는 거라 버튼·결과 문구가 다르다. */}
      <SweepSection
        icon="🪑"
        title="참여자 데이터 정리"
        kind="fix"
        description={
          <>
            탈퇴한 회원 ID를 모임(<code>circles.members</code>)·자리(<code>events.participants</code>)
            참여자 목록에서 빼고 참여자 수를 실제 수로 맞춥니다. 탈퇴 시 자동으로
            정리되고 읽을 때도 걸러내지만, 그 전 잔재가 인원수를 부풀립니다.
          </>
        }
        sampleLabel={(s) =>
          `${s.kind === 'circle' ? 'circles' : 'events'}/${s.uid}${s.name ? ` (${s.name})` : ''} · 탈퇴 ${s.removed}명 뺌`
        }
        runSweep={sweepOrphanParticipants}
      />
    </div>
  );
}

// ─── Reusable sweep section ──────────────────────────────────────────────
//
// Each sweep follows the same UX: explainer → dry-run / live buttons →
// result panel. The only thing that changes is the function called and
// the sample label format. Splitting it out keeps both sections in lock-
// step — a tweak to the layout (e.g. adding an "abort" button later)
// happens in one place.

interface SweepResult<S> {
  scanned: number;
  orphans: number;
  deleted: number;
  errors: number;
  elapsedMs: number;
  sample: S[];
}

function SweepSection<S extends { uid: string; createdAt?: Date | null }>({
  icon,
  title,
  description,
  sampleLabel,
  runSweep,
  kind = 'delete',
}: {
  icon: string;
  title: string;
  description: React.ReactNode;
  sampleLabel: (s: S) => string;
  runSweep: (opts: { dryRun: boolean }) => Promise<SweepResult<S>>;
  /** delete = 문서를 영구 삭제, fix = 문서를 고쳐 씀(참여자 정리). 문구만 다르다. */
  kind?: 'delete' | 'fix';
}) {
  const words = kind === 'fix'
    ? { confirm: '참여자 목록을 고쳐 씁니다. 빠진 ID는 되돌릴 수 없어요.', run: '🛠️ 정리 실행', runPlain: '정리 실행', running: '🛠️ 정리 중…', done: '정리 완료', found: '정리 대상', planned: '정리 예정', did: '정리됨', unit: '문서' }
    : { confirm: '영구 삭제합니다. 되돌릴 수 없어요.', run: '🗑️ 영구 삭제 실행', runPlain: '영구 삭제 실행', running: '🗑️ 삭제 중…', done: '삭제 완료', found: '고아 발견', planned: '삭제 예정', did: '삭제됨', unit: '게시물' };
  const [running, setRunning] = useState<'dry' | 'live' | null>(null);
  const [result, setResult] = useState<SweepResult<S> | null>(null);
  const [lastMode, setLastMode] = useState<'dry' | 'live' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onRun = async (mode: 'dry' | 'live') => {
    if (mode === 'live') {
      const ok = confirm(
        `${title}: ${words.confirm}\n` +
          '먼저 "미리보기"로 어떤 것들이 지워질지 확인하셨나요?\n\n' +
          '계속하려면 확인을 눌러주세요.'
      );
      if (!ok) return;
    }
    setRunning(mode);
    setError(null);
    try {
      const r = await runSweep({ dryRun: mode === 'dry' });
      setResult(r);
      setLastMode(mode);
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(null);
    }
  };

  return (
    <section className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="p-5 border-b border-gray-100">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center text-xl">
            {icon}
          </div>
          <div className="min-w-0">
            <h2 className="font-bold text-gray-900">{title}</h2>
            <p className="text-sm text-gray-500 mt-1 leading-relaxed">
              {description}
            </p>
          </div>
        </div>
      </div>

      <div className="p-5 bg-amber-50/40 border-b border-amber-100">
        <div className="text-xs text-amber-900 space-y-1">
          <p className="font-semibold">실행 전 확인</p>
          <ul className="list-disc list-inside space-y-1 text-amber-800">
            <li>
              <strong>미리보기</strong>를 먼저 실행해 몇 개·어떤 {words.unit}이
              대상인지 확인하세요.
            </li>
            <li>
              정상 삭제 경로는 자동 cascading 되므로 결과가 0개여도 정상입니다.
            </li>
            <li>대량(수천 개)이 나오면 한 번 더 점검 후 진행하세요.</li>
          </ul>
        </div>
      </div>

      <div className="p-5 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => onRun('dry')}
          disabled={running !== null}
          className="px-4 py-2.5 rounded-xl text-sm font-semibold border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {running === 'dry' ? '🔍 스캔 중…' : '🔍 미리보기 (삭제 없이 스캔)'}
        </button>
        <button
          type="button"
          onClick={() => onRun('live')}
          disabled={running !== null}
          className="px-4 py-2.5 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {running === 'live' ? words.running : words.run}
        </button>
      </div>

      {error && (
        <div className="px-5 pb-5">
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
            실행 중 오류가 발생했어요:{' '}
            <code className="font-mono">{error}</code>
          </div>
        </div>
      )}

      {result && (
        <div className="border-t border-gray-100 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <span
              className={
                'px-2 py-0.5 rounded-md text-xs font-bold ' +
                (lastMode === 'dry'
                  ? 'bg-blue-100 text-blue-700'
                  : 'bg-green-100 text-green-700')
              }
            >
              {lastMode === 'dry' ? '미리보기 결과' : words.done}
            </span>
            <span className="text-xs text-gray-500">
              {(result.elapsedMs / 1000).toFixed(1)}초 소요
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="전체 스캔" value={result.scanned} />
            <Stat label={words.found} value={result.orphans} tone="warning" />
            <Stat
              label={lastMode === 'dry' ? words.planned : words.did}
              value={lastMode === 'dry' ? result.orphans : result.deleted}
              tone="danger"
            />
            <Stat
              label="오류"
              value={result.errors}
              tone={result.errors > 0 ? 'danger' : 'muted'}
            />
          </div>

          {result.sample.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-700 mb-2">
                샘플 ({result.sample.length}건 표시)
              </p>
              <div className="bg-gray-50 rounded-lg border border-gray-200 divide-y divide-gray-100">
                {result.sample.map((s) => (
                  <div
                    key={sampleLabel(s)}
                    className="px-3 py-2 text-xs font-mono text-gray-700 flex items-center justify-between gap-3"
                  >
                    <span className="truncate">{sampleLabel(s)}</span>
                    <span className="shrink-0 text-gray-400">
                      {formatDate(s.createdAt ?? null)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.orphans === 0 && (
            <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm text-green-800">
              🌱 깨끗합니다. 정리할 항목이 없어요.
            </div>
          )}

          {lastMode === 'dry' && result.orphans > 0 && (
            <p className="text-xs text-gray-500">
              실제로 실행하려면 위의 <strong>{words.runPlain}</strong> 버튼을
              눌러주세요.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function Stat({
  label,
  value,
  tone = 'default',
}: {
  label: string;
  value: number;
  tone?: 'default' | 'warning' | 'danger' | 'muted';
}) {
  const toneClass =
    tone === 'danger'
      ? 'text-red-700'
      : tone === 'warning'
      ? 'text-amber-700'
      : tone === 'muted'
      ? 'text-gray-400'
      : 'text-gray-900';
  return (
    <div className="bg-gray-50 rounded-lg p-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className={`text-2xl font-bold mt-0.5 ${toneClass}`}>
        {value.toLocaleString()}
      </p>
    </div>
  );
}
