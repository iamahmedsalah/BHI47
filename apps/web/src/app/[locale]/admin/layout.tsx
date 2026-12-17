'use client';

import React, { useMemo } from 'react';
import { useParams, usePathname } from 'next/navigation';
import AdminSidebar from '@/components/admin/sidebar';
import AdminHeader from '@/components/admin/header';
import { Footer } from '@/components/ui/footer';
import { useUIStore } from '@/store/ui-store';
import { getGradeAccess } from '@/features/grades/access';
import { useAuth } from '@/providers/auth-provider';
import { RestrictedFeature } from '@/components/admin/restricted-feature';
import { PERMISSIONS, STUDENT_READ_PERMISSIONS } from '@student-portal/shared';
import { cn } from '@/lib/cn';
import { LoadingState } from '@/components/ui/feedback';

interface AdminRouteRule {
  pattern: RegExp;
  permission?: string;
  permissions?: readonly string[];
  adminOnly?: boolean;
  canAccess?: (user: NonNullable<ReturnType<typeof useAuth>['user']>) => boolean;
  nameAr: string;
  nameEn: string;
}

const ADMIN_ROUTE_RULES: AdminRouteRule[] = [
  {
    pattern: /^\/[^/]+\/admin\/student-codes/,
    permission: PERMISSIONS.STUDENT_CODES_READ,
    nameAr: 'تدقيق أكواد الطلاب',
    nameEn: 'Student code audit',
  },
  {
    pattern: /^\/[^/]+\/admin\/admissions/,
    permission: PERMISSIONS.ADMISSIONS_ACCESS,
    nameAr: 'فترات القبول',
    nameEn: 'Admission periods',
  },
  {
    pattern: /^\/[^/]+\/admin\/tuition\/settlements/,
    permission: PERMISSIONS.TUITION_SETTLEMENTS_READ,
    nameAr: 'التسويات المالية',
    nameEn: 'Financial settlements',
  },
  {
    pattern: /^\/[^/]+\/admin\/academic-advising/,
    permission: PERMISSIONS.ADVISING_READ,
    nameAr: 'الإرشاد والتسجيل الأكاديمي',
    nameEn: 'Academic Advising & Course Registration',
  },
  {
    pattern: /^\/[^/]+\/admin\/registrations/,
    permission: PERMISSIONS.ADVISING_READ,
    nameAr: 'تسجيل المقررات',
    nameEn: 'Course Registrations',
  },
  {
    pattern: /^\/[^/]+\/admin\/students/,
    permissions: STUDENT_READ_PERMISSIONS,
    nameAr: 'إدارة شؤون الطلاب',
    nameEn: 'Students Management',
  },
  {
    pattern: /^\/[^/]+\/admin\/attendance/,
    permission: PERMISSIONS.ATTENDANCE_READ,
    nameAr: 'الحضور والغياب الذكي',
    nameEn: 'Smart QR Attendance',
  },
  {
    pattern: /^\/[^/]+\/admin\/courses/,
    permission: PERMISSIONS.COURSES_READ,
    nameAr: 'إدارة المواد والمقررات الدراسية',
    nameEn: 'Courses Management',
  },
  {
    pattern: /^\/[^/]+\/admin\/quizzes/,
    permission: PERMISSIONS.QUIZZES_READ,
    nameAr: 'إدارة الاختبارات الإلكترونية (الكويزات)',
    nameEn: 'Course Quizzes Management',
  },
  {
    pattern: /^\/[^/]+\/admin\/grades/,
    canAccess: (user) => getGradeAccess(user).canOpen,
    nameAr: 'إدارة الدرجات والنتائج',
    nameEn: 'Grades & Results Management',
  },
  {
    pattern: /^\/[^/]+\/admin\/academic-emails/,
    permission: PERMISSIONS.ACADEMIC_EMAILS_READ,
    nameAr: 'البريد الأكاديمي للطلاب',
    nameEn: 'Academic Emails Management',
  },
  {
    pattern: /^\/[^/]+\/admin\/complaints/,
    permission: PERMISSIONS.COMPLAINTS_READ,
    nameAr: 'إدارة الشكاوى والتذاكر الأكاديمية',
    nameEn: 'Complaints & Inquiries',
  },
  {
    pattern: /^\/[^/]+\/admin\/uploads/,
    permission: PERMISSIONS.UPLOADS_IMPORT,
    nameAr: 'رفع واستيراد البيانات',
    nameEn: 'Data Uploads & Import',
  },
  {
    pattern: /^\/[^/]+\/admin\/exam-schedules/,
    permission: PERMISSIONS.EXAM_SCHEDULES_READ,
    nameAr: 'جداول الامتحانات وتوزيع اللجان',
    nameEn: 'Exam Schedules & Hall Allocations',
  },
  {
    pattern: /^\/[^/]+\/admin\/settings/,
    permission: PERMISSIONS.COMPLAINTS_MANAGE_SETTINGS,
    nameAr: 'إعدادات النظام الأكاديمي',
    nameEn: 'System Settings',
  },
  {
    pattern: /^\/[^/]+\/admin\/notifications/,
    nameAr:'مركز الإشعارات',
    nameEn:'Notification center',
  },
  {
    pattern: /^\/[^/]+\/admin\/staff/,
    permission: PERMISSIONS.STAFF_READ,
    nameAr: 'إدارة حسابات الموظفين والصلاحيات',
    nameEn: 'Staff & Permissions Management',
  },
  {
    pattern: /^\/[^/]+\/admin\/chat-audit/,
    adminOnly: true,
    nameAr: 'سجل محادثات المساعد الذكي',
    nameEn: 'AI Chat Audit',
  },
  {
    pattern: /^\/[^/]+\/admin\/metrics/,
    adminOnly: true,
    nameAr: 'مؤشرات الأداء والخادم (APM)',
    nameEn: 'System Metrics & APM Monitor',
  },
];

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const params = useParams();
  const pathname = usePathname();
  const locale = (params?.locale as string) || 'ar';
  const isArabic = locale.startsWith('ar');
  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const { user, loading, isLoggingOut } = useAuth();

  // Route-level staff permission validation
  const restriction = useMemo(() => {
    if (loading || isLoggingOut || !user || user.role === 'admin') {
      return null;
    }

    if (user.role === 'staff') {
      for (const rule of ADMIN_ROUTE_RULES) {
        if (rule.pattern.test(pathname)) {
          if (rule.adminOnly) {
            return {
              featureName: isArabic ? rule.nameAr : rule.nameEn,
              description: isArabic
                ? 'هذا القسم مخصص لمدير النظام فقط (Administrator Only).'
                : 'This section is strictly reserved for Administrators.',
            };
          }
          if ((rule.canAccess && !rule.canAccess(user)) ||
            (rule.permission && !user.permissions?.includes(rule.permission)) ||
            (rule.permissions && !rule.permissions.some((permission) => user.permissions?.includes(permission)))) {
            return {
              permission: rule.permission ?? rule.permissions?.join(' | '),
              featureName: isArabic ? rule.nameAr : rule.nameEn,
            };
          }
          break;
        }
      }
    }

    return null;
  }, [loading, isLoggingOut, user, pathname, isArabic]);

  // Mount protected query consumers only after authentication and the first-login gate.
  if (loading || isLoggingOut || !user || user.role === 'student' || user.mustChangePassword) {
    return <LoadingState title={isArabic ? 'جارٍ التحقق من الجلسة...' : 'Checking session...'} />;
  }

  return (
    <div
      data-admin-shell=""
      className="min-h-dvh"
    >
      {/* Sidebar — fixed to start (left in LTR, right in RTL) */}
      <AdminSidebar />

      {/* Main Content — offset by sidebar width from start */}
      <div
        className={cn(
          'flex min-h-dvh min-w-0 flex-col motion-safe:transition-[margin] motion-safe:duration-300',
          sidebarOpen ? 'lg:ms-72' : 'lg:ms-28',
        )}
      >
        <AdminHeader />
        <main data-admin-content="" className="w-full min-w-0 flex-1 px-3 py-3 sm:p-4 md:p-6">
          {restriction ? (
            <RestrictedFeature
              permission={restriction.permission}
              featureName={restriction.featureName}
              description={restriction.description}
            />
          ) : (
            children
          )}
        </main>
        
        <Footer role="admin" locale={locale} />
      </div>
    </div>
  );
}
