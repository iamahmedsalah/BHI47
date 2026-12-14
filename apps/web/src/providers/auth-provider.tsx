'use client';

import React, { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useRouter, usePathname } from 'next/navigation';
import { toast } from 'sonner';
import { useTheme } from '@/providers/theme-provider';
import { isAuthEntryRoute, isPublicRoute, isPublicMarketingRoute } from '@/lib/public-routes';
import type { AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { ReauthDialog } from '@/components/auth/reauth-dialog';
import { SessionTimeoutDialog } from '@/components/common/session-timer-widget';
import { confirmManualLogout } from '@/hooks/use-session-timer';
import { usePortalPresence } from '@/hooks/use-portal-presence';

interface User {
  _id: string;
  name: string;
  nameAr?: string;
  nameEn?: string;
  role: 'admin' | 'staff' | 'student';
  staffType?: string;
  titlePrefix?: string;
  email?: string;
  studentCode?: string;
  permissions?: string[];
  mustChangePassword: boolean;
  theme?: 'light' | 'dark' | 'system';
  session?: {
    idleExpiresAt: string;
    absoluteExpiresAt: string;
    idleTimeoutSeconds: number;
  };
}

interface StudentLoginPayload {
  studentCode: string;
  password: string;
}

interface AdminLoginPayload {
  email: string;
  password: string;
}

interface GoogleLoginPayload {
  credential: string;
  nonceFlowId?: string;
  nonceProof?: string;
}

interface PasskeyLoginPayload {
  flowId: string;
  flowToken: string;
  response: AuthenticationResponseJSON;
}
type LoginPayload = StudentLoginPayload | AdminLoginPayload | GoogleLoginPayload | PasskeyLoginPayload;

interface LoginResponse {
  user: User;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isLoggingOut: boolean;
  login: (
    type: 'student' | 'admin' | 'google' | 'passkey',
    data: LoginPayload,
    options?: { returnUrl?: string | null },
  ) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isLoggingOut: false,
  login: async () => { },
  logout: async () => { },
});

function getSafeStudentReturnPath(
  returnUrl: string | null | undefined,
  locale: string,
): string | null {
  if (!returnUrl || typeof window === 'undefined') return null;

  try {
    const url = new URL(returnUrl, window.location.origin);
    if (url.origin !== window.location.origin) return null;

    const allowedPaths = new Set([
      `/${locale}/attendance/check-in`,
      '/attendance/check-in',
    ]);
    if (!allowedPaths.has(url.pathname)) return null;

    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export const useAuth = () => useContext(AuthContext);

export function AuthProvider({
  children,
  locale,
}: {
  children: React.ReactNode;
  locale: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const loginInFlight = useRef<Promise<void> | null>(null);
  const logoutInFlight = useRef<Promise<void> | null>(null);

  const meQuery = useQuery({
    queryKey: queryKeys.auth.me,
    queryFn: async ({ signal }) => {
      const res = await api.get<User>('/auth/me', { signal });
      return res.data;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false,
    enabled: !isLoggingOut && !isPublicMarketingRoute(pathname),
  });

  const confirmPresence = usePortalPresence(meQuery.data?._id,
    !isLoggingOut && !meQuery.isError && !meQuery.data?.mustChangePassword && !isPublicRoute(pathname),
    meQuery.data?.session?.absoluteExpiresAt);

  const executeLogin = useCallback(async (
    type: 'student' | 'admin' | 'google' | 'passkey',
    data: LoginPayload,
    options?: { returnUrl?: string | null },
  ) => {
    const endpoint =
      type === 'student'
        ? '/auth/student/login'
        : type === 'admin'
          ? '/auth/admin/login'
          : type === 'passkey' ? '/auth/passkeys/login/verify' : '/auth/google/login';
    const toastId = toast.loading(
      locale === 'ar' ? 'جاري تسجيل الدخول...' : 'Signing you in...',
    );

    try {
      // Stop an initial anonymous probe from racing the login verification and
      // overwriting the newly authenticated query cache.
      await queryClient.cancelQueries({ queryKey: queryKeys.auth.me });
      const payload = type === 'passkey' && 'flowToken' in data
        ? { flowId: data.flowId, response: data.response } : data;
      const config = type === 'passkey' && 'flowToken' in data
        ? { headers: { 'x-passkey-flow': data.flowToken } } : undefined;
      const res = await api.post<LoginResponse>(endpoint, payload, config);

      // Confirm the browser really stored the session cookie. Browsers that block
      // third-party cookies accept the login response but drop Set-Cookie, which
      // later surfaces as a confusing "Unauthorized" on the first protected request.
      let sessionUser: User = res.data.user;
      try {
        const me = await api.get<User>('/auth/me');
        sessionUser = { ...res.data.user, ...me.data };
      } catch {
        throw {
          statusCode: 401,
          code: 'SESSION_COOKIE_NOT_STORED',
          message:
            locale === 'ar'
              ? 'تعذر حفظ جلسة الدخول في هذا المتصفح. فعّل ملفات تعريف الارتباط (Cookies) للمواقع الخارجية أو افتح الموقع من متصفح آخر.'
              : 'Your browser did not keep the login session. Allow third-party cookies for this site or try another browser.',
        };
      }

      queryClient.setQueryData(queryKeys.auth.me, sessionUser);
      toast.success(
        locale === 'ar' ? 'تم تسجيل الدخول بنجاح' : 'Logged in successfully',
        { id: toastId },
      );

      if (sessionUser.role === 'student') {
        const returnPath = getSafeStudentReturnPath(options?.returnUrl, locale);
        router.replace(returnPath ?? `/${locale}/dashboard`);
      } else {
        router.replace(`/${locale}/admin`);
      }
    } catch (error) {
      toast.dismiss(toastId);
      throw error;
    }
  }, [locale, queryClient, router]);

  const login = useCallback((...args: Parameters<typeof executeLogin>) => {
    if (loginInFlight.current) return loginInFlight.current;
    const pending = executeLogin(...args);
    loginInFlight.current = pending;
    const clear = () => {
      if (loginInFlight.current === pending) loginInFlight.current = null;
    };
    void pending.then(clear, clear);
    return pending;
  }, [executeLogin]);

  const executeLogout = useCallback(async () => {
    setIsLoggingOut(true);

    const userRole = meQuery.data?.role;
    const isAdminPath = pathname.startsWith(`/${locale}/admin`);
    const targetLogin =
      userRole === 'admin' || userRole === 'staff' || isAdminPath
        ? `/${locale}/login/admin`
        : `/${locale}/login/student`;

    try {
      await confirmManualLogout();
    } catch {
      setIsLoggingOut(false);
      toast.error(locale === 'ar'
        ? 'تعذّر تسجيل الخروج. حاول مرة أخرى.'
        : 'Could not log out. Please try again.');
      return;
    }

    if (typeof window !== 'undefined' && window.google?.accounts?.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch {
        // ignore if GIS not loaded
      }
    }

    await queryClient.cancelQueries();
    queryClient.clear();

    if (typeof window !== 'undefined') {
      try {
        sessionStorage.clear();
      } catch {}
    }

    // Show logout confirmation notification
    toast.success(
      locale === 'ar' ? 'تم تسجيل الخروج بنجاح' : 'Logged out successfully',
    );

    // Hard navigation to target login page completely clears in-memory state and router cache
    if (typeof window !== 'undefined') {
      window.location.replace(targetLogin);
    } else {
      router.replace(targetLogin);
    }
  }, [locale, meQuery.data?.role, pathname, queryClient, router]);

  const logout = useCallback(() => {
    if (logoutInFlight.current) return logoutInFlight.current;
    const pending = executeLogout().finally(() => {
      logoutInFlight.current = null;
    });
    logoutInFlight.current = pending;
    return pending;
  }, [executeLogout]);

  const { setTheme, theme: currentTheme } = useTheme();

  useEffect(() => {
    if (meQuery.isLoading || isLoggingOut) return;

    const isPublicPath = isPublicRoute(pathname);
    const isAuthEntryPath = isAuthEntryRoute(pathname);

    const user = meQuery.data || null;

    if (!user) {
      if (!isPublicPath) {
        const isAdminPath = pathname.startsWith(`/${locale}/admin`);
        router.push(
          isAdminPath ? `/${locale}/login/admin` : `/${locale}/login/student`,
        );
      }
      return;
    }

    if (user.mustChangePassword && pathname !== `/${locale}/login/change-password`) {
      toast.warning(
        locale === 'ar'
          ? 'يجب تغيير كلمة المرور قبل المتابعة'
          : 'You must change your password before proceeding',
      );
      router.push(`/${locale}/login/change-password`);
      return;
    }

    if (!user.mustChangePassword && pathname === `/${locale}/login/change-password`) {
      if (user.role === 'student') {
        router.push(`/${locale}/dashboard`);
      } else {
        router.push(`/${locale}/admin`);
      }
      return;
    }

    if (isAuthEntryPath && pathname !== `/${locale}/login/change-password` && pathname !== '/login/change-password') {
      if (user.role === 'student') {
        const returnUrl =
          typeof window === 'undefined'
            ? null
            : new URLSearchParams(window.location.search).get('returnUrl');
        router.push(
          getSafeStudentReturnPath(returnUrl, locale) ?? `/${locale}/dashboard`,
        );
      } else {
        router.push(`/${locale}/admin`);
      }
      return;
    }

    if (pathname.startsWith(`/${locale}/admin`) && user.role === 'student') {
      toast.error(
        locale === 'ar' ? 'غير مصرح لك بدخول هذه الصفحة' : 'Unauthorized access',
      );
      router.push(`/${locale}/dashboard`);
      return;
    }

    if (pathname.startsWith(`/${locale}/dashboard`) && user.role !== 'student') {
      toast.error(
        locale === 'ar' ? 'غير مصرح لك بدخول هذه الصفحة' : 'Unauthorized access',
      );
      router.push(`/${locale}/admin`);
      return;
    }
  }, [meQuery.data, meQuery.isLoading, isLoggingOut, pathname, locale, router]);

  useEffect(() => {
    if (meQuery.data?.theme && meQuery.data.theme !== currentTheme) {
      setTheme(meQuery.data.theme);
    }
  }, [meQuery.data?.theme, currentTheme, setTheme]);

  const contextValue = React.useMemo<AuthContextType>(
    () => ({
      user: meQuery.data || null,
      loading: meQuery.isLoading,
      isLoggingOut,
      login,
      logout,
    }),
    [meQuery.data, meQuery.isLoading, isLoggingOut, login, logout],
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
      {meQuery.data?._id && !isLoggingOut && (
        <SessionTimeoutDialog
          key={`${meQuery.data._id}:${meQuery.data.session?.absoluteExpiresAt ?? ""}`}
          onPresenceConfirmed={confirmPresence}
          role={meQuery.data.role}
          locale={locale}
          enabled={!meQuery.isError && !isLoggingOut}
          serverIdleExpiresAt={meQuery.data.session?.idleExpiresAt}
          idleTimeoutSeconds={meQuery.data.session?.idleTimeoutSeconds}
          onLogout={logout}
        />
      )}
      <ReauthDialog />
    </AuthContext.Provider>
  );
}
