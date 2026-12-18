'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User,
  AuthProvider as FirebaseAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  OAuthProvider,
  signOut as firebaseSignOut,
  onAuthStateChanged,
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { type AdminRole, type Permission, can } from '@/types';

// Auth source of truth: admins/{email} Firestore collection only.
// Doc must exist with active !== false. role field sets permission level.
// 카카오 로그인은 firebaseUser.email이 비어 온다. admins/{email} 조회에 쓴 이메일을
// 화면에도 넘겨야 "누가 처리했나"를 적을 수 있어서(삭제 요청·고객 문의 처리 버튼이
// user.email이 없으면 조용히 아무 것도 안 하던 문제, 2026-12-18) 역할과 함께 돌려준다.
async function resolveAdminEmail(firebaseUser: User): Promise<string> {
  // Diagnostic dump — Firebase Auth is dropping email somewhere; log every
  // surface where we might find it so we can see which one's populated.
  console.log('[getAdminRole] firebaseUser:', {
    uid: firebaseUser.uid,
    email: firebaseUser.email,
    displayName: firebaseUser.displayName,
    providerData: firebaseUser.providerData,
  });

  // Try every possible email source in order of preference.
  let email = (
    firebaseUser.email
    || firebaseUser.providerData.find((p) => p.email)?.email
    || ''
  ).toLowerCase();

  if (!email) {
    // Final fallback: pull email from the ID token claims directly.
    try {
      const tokenResult = await firebaseUser.getIdTokenResult(true);
      console.log('[getAdminRole] id-token claims:', tokenResult.claims);
      const claimEmail = tokenResult.claims.email;
      if (typeof claimEmail === 'string') email = claimEmail.toLowerCase();
    } catch (err) {
      console.error('[getAdminRole] getIdTokenResult failed:', err);
    }
  }

  return email;
}

async function getAdminRole(firebaseUser: User): Promise<{ role: AdminRole | null; email: string | null }> {
  const email = await resolveAdminEmail(firebaseUser);
  if (!email) {
    console.warn('[getAdminRole] no email found on firebaseUser, providerData, or ID token claims — aborting lookup');
    return { role: null, email: null };
  }
  try {
    const adminDoc = await getDoc(doc(db, 'admins', email));
    if (!adminDoc.exists()) {
      console.warn(`[getAdminRole] admins/${email} doc does not exist`);
      return { role: null, email };
    }
    const data = adminDoc.data();
    if (data?.active === false) {
      console.warn(`[getAdminRole] admins/${email} is disabled (active: false)`);
      return { role: null, email };
    }
    return { role: (data?.role as AdminRole) ?? 'viewer', email };
  } catch (err) {
    // Most common causes: bad API key / referrer restriction / network /
    // Firestore rules. Logging the raw error so we can stop guessing.
    console.error(`[getAdminRole] Firestore read failed for admins/${email}:`, err);
    return { role: null, email };
  }
}

function authCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return '';
}

// 이 브라우저(임베디드 미리보기 포함)는 window.open을 막는다. 팝업이
// 막히면 같은 탭으로 넘겨야 Google 화면이 실제로 뜬다.
function shouldUseRedirect(err: unknown): boolean {
  const code = authCode(err);
  return code === 'auth/popup-blocked'
    || code === 'auth/operation-not-supported-in-this-environment';
}

function toLoginError(err: unknown, fallback: string): Error {
  if (err instanceof Error && !authCode(err)) return err;
  const code = authCode(err);
  const known: Record<string, string> = {
    'auth/popup-blocked': '브라우저가 로그인 창을 막았습니다. 잠시 후 같은 화면에서 다시 열립니다.',
    'auth/popup-closed-by-user': '로그인 창이 닫혔습니다.',
    'auth/cancelled-popup-request': '로그인을 다시 시도해 주세요.',
    'auth/unauthorized-domain': '이 주소는 Google 로그인 허용 목록에 없습니다.',
    'auth/network-request-failed': '네트워크 연결을 확인해 주세요.',
  };
  return new Error(known[code] ?? fallback);
}

async function requireAdmin(firebaseUser: User, deniedMessage: string) {
  const role = await getAdminRole(firebaseUser);
  if (!role) {
    await firebaseSignOut(auth);
    throw new Error(deniedMessage);
  }
}

// Strict Mode가 effect를 두 번 돌려도 getRedirectResult는 한 번만 소비된다.
// 첫 호출이 결과를 가져가면 두 번째는 null이라, 로그인이 조용히 사라진다.
let redirectOnce: ReturnType<typeof getRedirectResult> | null = null;
function loadRedirectResult() {
  if (!redirectOnce) {
    redirectOnce = getRedirectResult(auth).catch((err) => {
      redirectOnce = null;
      throw err;
    });
  }
  return redirectOnce;
}

async function signInWithProvider(provider: FirebaseAuthProvider, deniedMessage: string) {
  try {
    const credential = await signInWithPopup(auth, provider);
    await requireAdmin(credential.user, deniedMessage);
  } catch (err) {
    if (!shouldUseRedirect(err)) throw toLoginError(err, deniedMessage);
    await signInWithRedirect(auth, provider);
  }
}

interface AuthContextType {
  user: User | null;
  /** admins/{email} 조회에 쓴 이메일. 카카오 로그인은 user.email이 비어서 이걸 써야 한다. */
  adminEmail: string | null;
  isAdmin: boolean;
  role: AdminRole | null;
  can: (permission: Permission) => boolean;
  loading: boolean;
  oauthNotice: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signInWithKakao: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<AdminRole | null>(null);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // 팝업이 막혀 같은 탭으로 나갔다가 돌아오면, 결과는 여기서만 도착한다.
    loadRedirectResult()
      .then(async (result) => {
        if (cancelled || !result) return;
        const { role: adminRole } = await getAdminRole(result.user);
        if (!adminRole) {
          await firebaseSignOut(auth);
          if (!cancelled) {
            setOauthNotice('관리자 권한이 없습니다. Firestore admins 컬렉션에 이메일을 추가하세요.');
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setOauthNotice(toLoginError(err, '로그인에 실패했습니다.').message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        const r = await getAdminRole(firebaseUser);
        setRole(r.role);
        setAdminEmail(r.email);
      } else {
        setRole(null);
        setAdminEmail(null);
      }
      setLoading(false);
    });
    return unsubscribe;
  }, []);

  const signIn = async (email: string, password: string) => {
    const credential = await signInWithEmailAndPassword(auth, email, password);
    const { role: r } = await getAdminRole(credential.user);
    if (!r) {
      await firebaseSignOut(auth);
      throw new Error('관리자 권한이 없습니다.');
    }
  };

  const signInWithGoogle = async () => {
    const provider = new GoogleAuthProvider();
    // GoogleAuthProvider's constructor only auto-adds the 'profile' scope.
    // Without explicitly requesting 'email', Google's id_token omits the
    // email claim — which breaks our admins/{email} lookup. The senior is
    // signed in but admin role resolution fails because we never see their
    // email. Add it explicitly so the OAuth consent screen requests it and
    // the resulting token carries it.
    provider.addScope('email');
    provider.setCustomParameters({ prompt: 'select_account' });
    setOauthNotice(null);
    await signInWithProvider(
      provider,
      '관리자 권한이 없습니다. Firestore admins 컬렉션에 이메일을 추가하세요.',
    );
  };

  const signInWithKakao = async () => {
    // 주의: oidc.kakao(모바일용)는 네이티브 앱 키 기준이라 웹 authorize 요청이
    // KOE033으로 거부된다. 웹은 REST API 키 기준의 oidc.kakao_web을 쓴다
    // (앱 auth_service.dart의 provider 매핑과 동일한 이름).
    // account_email 동의를 요청해야 id_token에 email이 실려 admins/{email}
    // 권한 조회가 가능하다.
    const provider = new OAuthProvider('oidc.kakao_web');
    provider.addScope('openid');
    provider.addScope('account_email');
    setOauthNotice(null);
    await signInWithProvider(
      provider,
      '관리자 권한이 없습니다. 관리자 계정 페이지에서 이 카카오 계정의 이메일을 추가하세요.',
    );
  };

  const signOut = async () => {
    await firebaseSignOut(auth);
    setRole(null);
    setAdminEmail(null);
  };

  return (
    <AuthContext.Provider value={{
      user,
      adminEmail,
      isAdmin: !!role,
      role,
      can: (permission: Permission) => can(role, permission),
      loading,
      oauthNotice,
      signIn,
      signInWithGoogle,
      signInWithKakao,
      signOut,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
