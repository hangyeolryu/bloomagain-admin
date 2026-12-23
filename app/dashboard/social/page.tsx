'use client';

// 인스타·스레드 — 계정 연결과 스레드 대기열.
// 인스타 글은 여기서 안 다룬다: bloomagain-website 레포의 큐(queue.txt)와 GitHub Actions가 올린다.

import { useCallback, useEffect, useState } from 'react';
import clsx from 'clsx';
import Header from '@/components/layout/Header';
import LoadingSpinner from '@/components/ui/LoadingSpinner';
import { useAuth } from '@/lib/auth-context';
import {
  callSocial, errorText,
  type PlanItem, type Platform, type SocialOverview, type SocialResult, type ThreadsPost,
} from '@/lib/social';

const MAX = 500;
const PRIMARY = 'rounded-lg bg-green-700 px-3 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:bg-gray-200 disabled:text-gray-500';
const PLAIN = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:text-gray-400';

const LINK_LABEL: Record<string, string> = { '/': '홈', '/gyeol': '결 테스트', '/dream': '꿈 이야기', '/blog': '블로그' };
const SOURCE_LABEL: Record<ThreadsPost['source'], string> = {
  seed: '넣어 둔 글', ai: 'AI가 쓴 글', manual: '직접 쓴 글', blog: '블로그 글로 AI가 씀', event: '서울 무료 전시로 AI가 씀',
};
const STATUS_LABEL: Record<string, string> = {
  draft: '초안', approved: '승인함', publishing: '올리는 중', published: '올라감', failed: '실패',
};

const day = (ms: number | null) =>
  ms ? new Date(ms).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric' }) : '';

const slot = (d: string) =>
  new Date(`${d}T12:00:00+09:00`).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' });

type Notice = { ok: boolean; text: string };
type Run = (action: string, data?: Record<string, unknown>, done?: (r: SocialResult) => string | Notice) => Promise<boolean>;

export default function SocialPage() {
  const { can } = useAuth();
  const [data, setData] = useState<SocialOverview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const run = useCallback<Run>(async (action, payload = {}, done) => {
    setBusy(action);
    setNotice(null);
    try {
      const r = await callSocial(action, payload);
      if (action === 'connectStart' && r.url) {
        window.location.assign(r.url);
        return true;
      }
      setData(r.overview);
      const msg = done?.(r);
      if (msg) setNotice(typeof msg === 'string' ? { ok: true, text: msg } : msg);
      return true;
    } catch (e) {
      setNotice({ ok: false, text: errorText(e) });
      return false;
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    callSocial('overview')
      .then((r) => {
        if (!alive) return;
        setData(r.overview);
        const p = new URLSearchParams(window.location.search).get('connected') as Platform | null;
        const a = p ? r.overview.accounts[p] : undefined;
        if (a?.connected) setNotice({ ok: true, text: `${a.label} @${a.username} 계정을 연결했어요.` });
      })
      .catch((e) => alive && setNotice({ ok: false, text: errorText(e) }));
    return () => {
      alive = false;
    };
  }, []);

  if (!can('manageUsers')) {
    return <p className="p-6 text-sm text-gray-600">관리자 이상만 볼 수 있는 화면이에요.</p>;
  }

  const groups: { title: string; list: ThreadsPost[]; empty: string }[] = data
    ? [
        { title: '확인이 필요해요', list: data.posts.filter((p) => ['failed', 'publishing'].includes(p.status) || p.replyStatus === 'failed'), empty: '' },
        { title: '승인한 글', list: data.posts.filter((p) => p.status === 'approved'), empty: '승인한 글이 없어요. 아래 초안을 읽어 보고 승인해 주세요.' },
        { title: '초안', list: data.posts.filter((p) => p.status === 'draft'), empty: '초안이 없어요. 새로 만들거나 직접 써 주세요.' },
        { title: '올라간 글', list: data.posts.filter((p) => p.status === 'published' && p.replyStatus !== 'failed').slice(0, 12), empty: '아직 올린 글이 없어요.' },
      ]
    : [];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Header title="인스타·스레드" subtitle="계정을 연결하고, 스레드에 올릴 글을 고릅니다" />

      {/* 목록 아래쪽 단추를 눌러도 결과가 보이게 화면 아래에 띄운다 */}
      {notice && (
        <p
          role="status"
          className={clsx('fixed inset-x-4 bottom-4 z-30 mx-auto max-w-xl rounded-xl border p-3 text-sm shadow-lg', notice.ok ? 'border-green-200 bg-green-50 text-green-900' : 'border-red-200 bg-red-50 text-red-800')}
        >
          {notice.text}
        </p>
      )}

      {!data ? (
        !notice && <LoadingSpinner />
      ) : (
        <>
          {data.plan && <Schedule plan={data.plan} autoPost={data.config.autoPost} />}

          <section className="grid gap-3 sm:grid-cols-2">
            <AccountCard platform="instagram" data={data} busy={busy} run={run}
              note="월·화·목·토 오전에 올라가요. 올릴 세트는 웹사이트 레포의 큐에 넣습니다." />
            <AccountCard platform="threads" data={data} busy={busy} run={run}
              note="자동 게시를 켜면 수·금 저녁 8시 30분에 한 건씩 올라가요. 수요일은 볼거리와 이야기, 금요일은 블로그 글이 먼저예요. 올릴 날짜를 정한 글은 그날 제일 먼저 올라가요." />
          </section>

          <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-4">
            <Toggle
              label="스레드 자동 게시"
              hint="켜기 전에 한 건을 '지금 올리기'로 올려 보세요."
              on={data.config.autoPost}
              disabled={busy !== null}
              onChange={(v) => run('settings', { autoPost: v }, () => (v ? '자동 게시를 켰어요.' : '자동 게시를 껐어요.'))}
            />
            <Toggle
              label="승인한 글만 올리기"
              hint="끄면 만든 지 하루 지난 초안도 승인 없이 올라가요. 걸리는 말이 있는 초안은 그래도 안 올라갑니다."
              on={data.config.requireApproval}
              disabled={busy !== null}
              onChange={(v) => run('settings', { requireApproval: v }, () => '설정을 바꿨어요.')}
            />
          </section>

          <Composer data={data} busy={busy} run={run} />

          {groups.map((g) =>
            g.list.length === 0 && !g.empty ? null : (
              <section key={g.title}>
                <h2 className="mb-2 text-base font-bold text-gray-900">
                  {g.title} <span className="text-sm font-normal text-gray-500">{g.list.length}</span>
                </h2>
                {g.list.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-gray-300 p-4 text-sm text-gray-500">{g.empty}</p>
                ) : (
                  <ul className="space-y-3">
                    {g.list.map((p) => (
                      // 상태나 본문이 바뀌면 입력칸을 새 값으로 다시 연다.
                      <PostCard key={`${p.id}-${p.status}-${p.text}-${p.linkPath}-${p.publishOn}`} p={p} data={data} busy={busy} run={run} />
                    ))}
                  </ul>
                )}
              </section>
            ),
          )}
        </>
      )}
    </div>
  );
}

const PLAN_LABEL: Record<PlanItem['state'], string> = {
  scheduled: '', published: '올라감', auto: '자동으로 만들어요', draft: '승인 전', empty: '비어 있음',
};

function Schedule({ plan, autoPost }: { plan: NonNullable<SocialOverview['plan']>; autoPost: boolean }) {
  const [all, setAll] = useState(false);
  const days = [...new Set(plan.items.map((x) => x.day))];
  const shown = all ? days : days.slice(0, 10);
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4">
      <h2 className="text-base font-bold text-gray-900">앞으로 올라갈 글</h2>
      <p className="mt-0.5 text-xs leading-relaxed text-gray-500">
        인스타는 오전, 스레드는 저녁 8시 30분에 올라가요. 월요일 아침마다 이번 주 일정을 알림으로 보내 드려요.
      </p>
      {plan.instagramError && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{plan.instagramError}</p>}
      {!autoPost && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">스레드 자동 게시가 꺼져 있어서 스레드 글은 올라가지 않아요.</p>}
      <ul className="mt-3 divide-y divide-gray-100">
        {shown.map((d) => (
          <li key={d} className="flex gap-3 py-2.5">
            <span className="w-24 shrink-0 pt-0.5 text-sm font-semibold tabular-nums text-gray-900">{slot(d)}</span>
            <ul className="min-w-0 flex-1 space-y-2">
              {plan.items.filter((x) => x.day === d).map((x, i) => (
                <li key={i} className="flex items-start gap-2 text-sm">
                  <span className={clsx('w-14 shrink-0 rounded px-1.5 py-0.5 text-center text-xs font-semibold', x.platform === 'instagram' ? 'bg-pink-50 text-pink-800' : 'bg-gray-100 text-gray-800')}>
                    {x.platform === 'instagram' ? '인스타' : '스레드'}
                  </span>
                  {x.image && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={x.image} alt="" loading="lazy" className="h-12 w-10 shrink-0 rounded object-cover" />
                  )}
                  <span className="min-w-0 flex-1 break-words text-gray-900">
                    {x.link ? <a href={x.link} target="_blank" rel="noopener noreferrer" className="underline">{x.title}</a> : x.title}
                    {x.state === 'auto' && <span className="text-gray-600">서울 갈 곳</span>}
                    {PLAN_LABEL[x.state] && (
                      <span className={clsx('text-xs', x.title || x.state === 'auto' ? 'ml-1.5' : '', x.state === 'empty' || x.state === 'draft' ? 'font-semibold text-amber-800' : 'text-gray-500')}>
                        {PLAN_LABEL[x.state]}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {days.length > 10 && (
        <button type="button" className={clsx(PLAIN, 'mt-3 w-full')} onClick={() => setAll(!all)}>
          {all ? '접기' : '8주 치 모두 보기'}
        </button>
      )}
    </section>
  );
}

function AccountCard({ platform, data, busy, run, note }: {
  platform: Platform; data: SocialOverview; busy: string | null; run: Run; note: string;
}) {
  const a = data.accounts[platform];
  const [now] = useState(() => Date.now());
  const expired = a.connected && (a.expiresAt ?? 0) <= now;
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold text-gray-900">{a.label}</p>
          <p className={clsx('mt-0.5 text-sm', expired ? 'text-red-700' : a.connected ? 'text-green-700' : 'text-gray-500')}>
            {expired ? `@${a.username} 연결이 만료됐어요` : a.connected ? `@${a.username} 연결됨` : '아직 연결하지 않았어요'}
          </p>
        </div>
        <button
          type="button"
          className={clsx(a.connected && !expired ? PLAIN : PRIMARY, 'shrink-0')}
          disabled={!a.configured || busy !== null}
          onClick={() => run('connectStart', { platform })}
        >
          {!a.configured ? '앱 설정 필요' : a.connected ? '다시 연결' : '연결하기'}
        </button>
      </div>
      {a.connected && !expired && (
        <p className="mt-2 text-xs text-gray-500">{day(a.expiresAt)}까지. 그 전에 자동으로 연장돼요.</p>
      )}
      <p className="mt-2 text-xs leading-relaxed text-gray-500">{note}</p>
      <details className="mt-2 text-xs text-gray-500">
        <summary className="cursor-pointer">Meta 앱에 등록할 리디렉션 주소</summary>
        <code className="mt-1 block select-all break-all rounded bg-gray-50 p-2 text-gray-700">{data.redirectUri}</code>
      </details>
    </div>
  );
}

function Toggle({ label, hint, on, disabled, onChange }: {
  label: string; hint: string; on: boolean; disabled: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm font-semibold text-gray-900">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-gray-500">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className={clsx('relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60', on ? 'bg-green-700' : 'bg-gray-300')}
      >
        <span className={clsx('absolute left-1 top-1 h-5 w-5 rounded-full bg-white transition-transform', on && 'translate-x-5')} />
      </button>
    </div>
  );
}

function LinkSelect({ value, paths, onChange }: { value: string; paths: string[]; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs text-gray-500">
      첫 댓글 링크
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900">
        {paths.map((p) => <option key={p} value={p}>{LINK_LABEL[p] ?? '이 블로그 글'}</option>)}
      </select>
    </label>
  );
}

function DateSelect({ value, data, own, onChange }: { value: string; data: SocialOverview; own?: string; onChange: (v: string) => void }) {
  const days = data.publishDays;
  if (!days) return null;
  // 다른 글이 맡은 날은 못 고른다. 지난 날짜는 다시 고르라고 그대로 보여 준다.
  const taken = new Set(data.posts.filter((p) => p.id !== own && (p.status === 'draft' || p.status === 'approved')).map((p) => p.publishOn));
  return (
    <label className="flex items-center gap-2 text-xs text-gray-500">
      올릴 날짜
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900">
        <option value="">순서대로</option>
        {value && !days.includes(value) && <option value={value}>{slot(value)} 지남</option>}
        {days.map((d) => <option key={d} value={d} disabled={taken.has(d)}>{slot(d)}{taken.has(d) && ' 다른 글 있음'}</option>)}
      </select>
    </label>
  );
}

function Composer({ data, busy, run }: { data: SocialOverview; busy: string | null; run: Run }) {
  const [text, setText] = useState('');
  const [linkPath, setLinkPath] = useState('/');
  const [on, setOn] = useState('');
  const n = Array.from(text.trim()).length;
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold text-gray-900">새 스레드 글</h2>
        <button
          type="button"
          className={PLAIN}
          disabled={busy !== null}
          onClick={() => run('makeDrafts', {}, (r) =>
            r.error ? { ok: false, text: `초안 ${r.made}개를 만들고 멈췄어요. ${r.error}` } : `초안 ${r.made}개를 만들었어요. 읽어 보고 승인해 주세요.`)}
        >
          {busy === 'makeDrafts' ? '만드는 중…' : '초안 3개 만들기'}
        </button>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        aria-label="새 스레드 글"
        placeholder="직접 쓸 글을 적어 주세요. 링크는 첫 댓글로 달려요."
        className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm leading-relaxed"
      />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <LinkSelect value={linkPath} paths={data.linkPaths} onChange={setLinkPath} />
        <DateSelect value={on} data={data} onChange={setOn} />
        <span className={clsx('text-xs tabular-nums', n > MAX ? 'text-red-700' : 'text-gray-500')}>{n}/{MAX}</span>
        <button
          type="button"
          className={clsx(PRIMARY, 'ml-auto')}
          disabled={busy !== null || n === 0 || n > MAX}
          onClick={async () => {
            if (await run('add', { text, linkPath, ...(on && { publishOn: on }) }, () => '초안에 넣었어요. 승인해야 올라가요.')) {
              setText('');
              setOn('');
            }
          }}
        >
          초안에 넣기
        </button>
      </div>
    </section>
  );
}

function PostCard({ p, data, busy, run }: { p: ThreadsPost; data: SocialOverview; busy: string | null; run: Run }) {
  const [text, setText] = useState(p.text);
  const [linkPath, setLinkPath] = useState(p.linkPath);
  const [on, setOn] = useState(p.publishOn ?? '');
  const editable = p.status === 'draft' || p.status === 'approved' || p.status === 'failed';
  const dirty = text !== p.text || linkPath !== p.linkPath || on !== (p.publishOn ?? '');
  const n = Array.from(text.trim()).length;
  const bad = n === 0 || n > MAX;
  const off = busy !== null;
  const body = { id: p.id, text, linkPath, ...(on !== (p.publishOn ?? '') && { publishOn: on || null }) };

  const publish = async () => {
    const ask = p.maybePublished
      ? '이미 스레드에 올라가 있을 수 있어요.\n스레드에서 없는 걸 확인하셨나요? 확인했으면 다시 올립니다.'
      : '지금 스레드에 공개로 올릴까요?';
    if (!window.confirm(ask)) return;
    await run('publishNow', { id: p.id, force: p.maybePublished }, (r) =>
      r.replyError ? { ok: false, text: `글은 올라갔는데 링크 댓글이 안 달렸어요. ${r.replyError}` } : '스레드에 올렸어요.');
  };

  return (
    <li className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
        <span className={clsx('rounded px-2 py-0.5 font-semibold', p.status === 'failed' ? 'bg-red-50 text-red-700' : 'bg-gray-100 text-gray-700')}>
          {STATUS_LABEL[p.status]}
        </span>
        <span>{SOURCE_LABEL[p.source]}{p.sourceTitle && `: ${p.sourceTitle}`}</span>
        <span>{p.publishedAt ? `${day(p.publishedAt)}에 올림` : `${day(p.createdAt)}에 만듦`}</span>
        {p.publishOn && (p.status === 'draft' || p.status === 'approved') && (
          <span className={clsx('rounded px-2 py-0.5 font-semibold', data.publishDays?.includes(p.publishOn) ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-900')}>
            {slot(p.publishOn)}{data.publishDays?.includes(p.publishOn) ? (p.status === 'approved' ? ' 저녁에 올라가요' : ' · 승인하면 올라가요') : ' · 날짜가 지났어요'}
          </span>
        )}
        {p.permalink && (
          <a href={p.permalink} target="_blank" rel="noopener noreferrer" className="font-semibold text-green-700 underline">스레드에서 보기</a>
        )}
      </div>

      {p.error && (
        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
          {p.error}{p.maybePublished && '. 올라갔을 수도 있으니 스레드에서 먼저 확인해 주세요.'}
        </p>
      )}
      {p.replyStatus === 'failed' && (
        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">링크 댓글이 안 달렸어요. {p.replyError}</p>
      )}
      {editable && p.warnings.length > 0 && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">한 번 더 봐 주세요: {p.warnings.join(' · ')}</p>
      )}

      {editable ? (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={Math.min(14, text.split('\n').length + 1)}
          aria-label="스레드 본문"
          className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm leading-relaxed"
        />
      ) : (
        <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-gray-900">{p.text}</p>
      )}
      <p className="mt-1 break-all text-xs text-gray-500">첫 댓글: {p.reply}</p>

      {editable && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <LinkSelect value={linkPath} paths={[...new Set([...data.linkPaths, p.linkPath])]} onChange={setLinkPath} />
          {p.status !== 'failed' && <DateSelect value={on} data={data} own={p.id} onChange={setOn} />}
          <span className={clsx('text-xs tabular-nums', bad ? 'text-red-700' : 'text-gray-500')}>{n}/{MAX}</span>
          <span className="grow" />
          {p.status === 'draft' && (
            <button type="button" className={PRIMARY} disabled={off || bad} onClick={() => run('approve', body, () => '승인했어요.')}>
              {dirty ? '고친 대로 승인' : '승인'}
            </button>
          )}
          {p.status === 'approved' && (
            <button type="button" className={PLAIN} disabled={off} onClick={() => run('unapprove', { id: p.id }, () => '초안으로 돌렸어요.')}>승인 취소</button>
          )}
          <button type="button" className={PLAIN} disabled={off || bad || !dirty} onClick={() => run('save', body, () => '저장했어요.')}>저장</button>
          <button
            type="button"
            className={PLAIN}
            disabled={off || dirty || !data.accounts.threads.connected}
            title={dirty ? '먼저 저장해 주세요' : undefined}
            onClick={publish}
          >
            {busy === 'publishNow' ? '올리는 중…' : '지금 올리기'}
          </button>
          <button
            type="button"
            className="rounded-lg px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:text-gray-400"
            disabled={off}
            onClick={() => window.confirm('이 글을 버릴까요?') && run('discard', { id: p.id }, () => '버렸어요.')}
          >
            버리기
          </button>
        </div>
      )}
      {p.replyStatus === 'failed' && (
        <button
          type="button"
          className={clsx(PLAIN, 'mt-3')}
          disabled={off}
          onClick={() =>
            window.confirm('스레드에서 링크 댓글이 없는 걸 확인하셨나요?') &&
            run('retryReply', { id: p.id }, (r) => (r.replyError ? { ok: false, text: r.replyError } : '링크 댓글을 달았어요.'))}
        >
          링크 댓글 다시 달기
        </button>
      )}
    </li>
  );
}
