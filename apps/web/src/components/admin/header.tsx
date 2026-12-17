'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';

import { useTranslations } from 'next-intl';
import Image from 'next/image';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { controlKeys } from '@/features/control/api';
import {StaffInbox,useInbox} from './notification-controls';
import { StudentNotificationHistory } from './student-notification-history';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import {
  Bell,
  Loader2,
  Inbox,
  Send,
  ExternalLink,
  CheckCheck,
  Menu,
  FileEdit,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import LangToggle from '@/components/ui/LangToggle';
import { Themes } from '@/components/ui/Themes';
import { useUIStore } from '@/store/ui-store';
import { useMaterialUploads } from '@/features/courses/material-upload-provider';
import { isUploadActive } from '@/features/courses/material-upload-queue';
import { MaterialUploadNotifications } from '@/features/courses/material-upload-status';
import { useAuth } from '@/providers/auth-provider';
import { PERMISSIONS } from '@student-portal/shared';
import {
  ControlPetitionNoticeList,
  useControlPetitionNotices,
} from '@/features/control/components/control-petition-notices';

export default function AdminHeader() {
  const params = useParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const allowed = (permission: string) =>
    user?.role === 'admin' || Boolean(user?.permissions?.includes(permission));
  const canReadNotifications = allowed(PERMISSIONS.NOTIFICATIONS_READ);
  const canSendNotifications = allowed(PERMISSIONS.NOTIFICATIONS_SEND)||allowed(PERMISSIONS.NOTIFICATIONS_STAFF_SEND);
  const canReadPetitions =
    allowed(PERMISSIONS.CONTROL_ACCESS) &&
    (allowed(PERMISSIONS.CONTROL_PETITIONS_CREATE) ||
      allowed(PERMISSIONS.CONTROL_PETITIONS_APPROVE));
  const locale = params.locale as string;
  const tNav = useTranslations('nav');
  const adminMobileSidebarOpen = useUIStore(
    (state) => state.adminMobileSidebarOpen,
  );
  const setAdminMobileSidebarOpen = useUIStore(
    (state) => state.setAdminMobileSidebarOpen,
  );

  const isAr = locale === 'ar';
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'all' | 'unread'>('unread');
  const [category, setCategory] = useState<'all' | 'petitions' | 'uploads' | 'messages'>(
    'all',
  );
  const petitionFeed = useControlPetitionNotices({
    userId: user?._id,
    enabled: canReadPetitions,
    locale,
    read: activeTab,
    onOpen: setIsNotificationsOpen,
  });
  const [audience, setAudience] = useState<'staff' | 'students'>('staff');
  const notices=useInbox(false);
  const notificationBadgeCount = petitionFeed.unread+(notices.data?.unread||0);
  const { tasks: uploadTasks } = useMaterialUploads();
  const uploadCount = uploadTasks.filter(
    (task) => isUploadActive(task) || task.status === 'failed',
  ).length;
  const canSeeUploads =
    Boolean(uploadTasks.length) || allowed(PERMISSIONS.COURSE_MATERIALS_WRITE);
  const showUploads = (category==='all'||category==='uploads') && canSeeUploads;
  const showPetitions = (category==='all'||category==='petitions') && canReadPetitions;
  const markAll = useMutation({
    mutationFn: () =>
      api.patch('/admin/control/petition-notifications/read-all'),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [...controlKeys.all, 'petition-notices', user?._id],
        }),
        queryClient.invalidateQueries({
          queryKey: controlKeys.petitionsSummary(),
        }),
      ]);
    },
    onError: () =>
      toast.error(
        isAr
          ? 'تعذّر تحديد الكل كمقروء'
          : 'Could not mark notifications as read',
      ),
  });

  return (
    <header className="z-30 bg-card/90 backdrop-blur-xl border border-white/10 shadow-2xl min-w-0 rounded-2xl mx-3 mt-3 flex flex-col justify-between gap-2.5 p-2.5 sm:p-4 md:mx-6 md:mt-6 lg:flex-row lg:items-center lg:gap-4">
      {/* Right/Start section: Logo & Institute Name */}
      <div className="flex min-w-0 items-center gap-2.5 lg:flex-1 lg:gap-3">
        <Image
          src="https://res.cloudinary.com/dkocrxpu4/image/upload/w_112,h_112,c_limit,f_auto,q_auto/v1770685642/logo_k8bbtk.webp"
          alt={isAr ? 'شعار المعهد' : 'Institute Logo'}
          width={44}
          height={44}
          className="size-9 shrink-0 rounded object-contain sm:size-11"
          priority
        />
        <div className="text-start min-w-0 flex-1">
          <h2 className="text-sm md:text-base font-bold text-foreground/90 leading-tight">
            <span className="lg:hidden">
              {isAr
                ? 'المعهد العالي للإدارة والحاسبات'
                : 'Institute of Management & Computing'}
            </span>
            <span className="hidden lg:block">
              {isAr
                ? 'المعهد العالى للعلوم الادارية المتقدمة والحاسبات'
                : 'Higher Institute for Advanced Administrative Sciences & Computer'}
            </span>
          </h2>
          <span className="text-xs text-primary font-semibold flex items-center gap-1.5 mt-0.5">
            <span className="h-1.5 w-1.5 rounded-full bg-primary inline-block" />
            {isAr ? 'لوحة تحكم الإدارة الأكاديمية' : 'Admin Control Panel'}
          </span>
        </div>
        <button
          id="admin-navigation-trigger"
          type="button"
          onClick={() => setAdminMobileSidebarOpen(true)}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-squircle border border-white/10 bg-card/95 text-foreground lg:hidden"
          aria-label={tNav('openNavigation')}
          aria-expanded={adminMobileSidebarOpen}
          aria-controls="admin-mobile-navigation"
          aria-haspopup="dialog"
        >
          <Menu className="h-5 w-5" />
        </button>
      </div>

      {/* Left/End section: language switcher, themes, notifications */}
      <div className="flex w-full min-w-0 items-center justify-end gap-2 border-t border-border/70 pt-2 sm:gap-3 lg:w-auto lg:border-t-0 lg:pt-0">
        {/* Action Controls */}
        <div className="portal-header-actions flex items-center gap-2">
          <div className="h-6 w-[1px] bg-white/10 hidden lg:block" />
          <LangToggle hideLabel />
          <Themes />

          {/* Notifications Slide-out Drawer */}
          <Sheet
            open={isNotificationsOpen}
            onOpenChange={(open) => {
              setIsNotificationsOpen(open);
              if (open) {
                setAudience('staff');
                setCategory('all');
                setActiveTab('unread');
                petitionFeed.reload();
              }
            }}
          >
            <SheetTrigger asChild>
              <button
                type="button"
                className="relative flex h-10 w-10 items-center rounded-squircle justify-center border border-border/80 bg-background/80 text-foreground transition-colors hover:text-primary hover:border-primary/50 cursor-pointer shadow-xs"
                aria-label={isAr ? 'الإشعارات' : 'Notifications'}
              >
                <Bell className="h-4 w-4" />
                {notificationBadgeCount > 0 && (
                  <span className="absolute top-1 end-1 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-primary px-0.5 text-[10px] font-bold text-primary-foreground">
                    {notificationBadgeCount > 9 ? '9+' : notificationBadgeCount}
                  </span>
                )}
              </button>
            </SheetTrigger>
            <SheetContent
              side={isAr ? 'left' : 'right'}
              className="notification-theme w-full sm:w-[28rem] bg-card border-border shadow-2xl backdrop-blur-md p-4 flex flex-col gap-3 h-full z-[100]"
            >
              <SheetHeader className="shrink-0 pe-9 py-2">
                <div className="flex items-center justify-between">
                  <SheetTitle className="text-lg font-bold text-foreground text-start flex items-center gap-2">
                    <Bell className="h-5 w-5 text-primary animate-wiggle" />
                    <span>{isAr ? 'إشعارات النظام' : 'Notifications'}</span>
                  </SheetTitle>
                  {canSendNotifications && (
                    <Link
                      href={`/${locale}/admin/notifications?compose=1`}
                      onClick={() => setIsNotificationsOpen(false)}
                      className="text-[11px] font-semibold text-primary hover:underline flex items-center gap-1"
                    >
                      <span>{isAr ? 'إرسال إشعار' : 'Send'}</span>
                      <Send className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </SheetHeader>

              <nav
                aria-label={isAr ? 'صناديق الإشعارات' : 'Notification feeds'}
                className="flex gap-1 rounded-xl bg-muted/60 p-1"
              >
                {(['staff', 'students'] as const).map((key) =>
                  key === 'students' && !canReadNotifications ? null : (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={audience === key}
                      className="flex-1 rounded-lg px-2 py-2.5 text-sm font-semibold text-muted-foreground aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-sm"
                      onClick={() => setAudience(key)}
                    >
                      {key === 'staff'
                        ? isAr
                          ? 'إشعاراتي'
                          : 'My inbox'
                        : isAr
                          ? 'سجل الطلاب'
                          : 'Student history'}
                    </button>
                  ),
                )}
              </nav>
              {audience === 'students' && canReadNotifications ? (
                <>
                  <StudentNotificationHistory />
                  <Link
                    href={`/${locale}/admin/notifications?tab=students`}
                    onClick={() => setIsNotificationsOpen(false)}
                    className="flex items-center justify-center gap-2 rounded-xl bg-primary/10 p-3 text-sm font-semibold text-primary"
                  >
                    <ExternalLink className="size-4" />
                    {isAr
                      ? 'إدارة إشعارات الطلاب'
                      : 'Manage student notifications'}
                  </Link>
                </>
              ) : (
                <>
                  <nav
                    data-admin-tab-strip=""
                    aria-label={isAr ? 'أقسام الموظفين' : 'Staff categories'}
                  >
                    <button
                      type="button"
                      aria-pressed={category === 'all'}
                      onClick={() => setCategory('all')}
                    >
                      <Inbox className="size-4" />
                      {isAr ? 'الكل' : 'All'}
                    </button>
                    <button type="button" aria-pressed={category==='messages'} onClick={()=>setCategory('messages')}><Send className="size-4"/>{isAr?'التعاميم':'Notices'} {notices.data?.unread||''}</button>
                    {canReadPetitions && (
                      <button
                        type="button"
                        aria-pressed={category === 'petitions'}
                        onClick={() => setCategory('petitions')}
                      >
                        <FileEdit className="size-4" />
                        {isAr ? 'الالتماسات' : 'Petitions'}
                      </button>
                    )}
                    {canSeeUploads && (
                      <button
                        type="button"
                        aria-pressed={category === 'uploads'}
                        onClick={() => setCategory('uploads')}
                      >
                        <Upload className="size-4" />
                        {isAr ? 'الرفع' : 'Uploads'} {uploadCount || ''}
                      </button>
                    )}
                  </nav>
                  {showPetitions && (
                    <div className="flex flex-wrap items-center gap-3 border-b pb-3 text-xs">
                      <button
                        type="button"
                        aria-pressed={activeTab === 'unread'}
                        className="aria-pressed:font-bold aria-pressed:text-primary"
                        onClick={() => setActiveTab('unread')}
                      >
                        {isAr ? 'غير مقروءة' : 'Unread'} ({petitionFeed.unread})
                      </button>
                      <button
                        type="button"
                        aria-pressed={activeTab === 'all'}
                        className="aria-pressed:font-bold aria-pressed:text-primary"
                        onClick={() => setActiveTab('all')}
                      >
                        {isAr ? 'الكل' : 'All'} ({petitionFeed.total})
                      </button>
                      {petitionFeed.unread > 0 && (
                        <button
                          type="button"
                          className="ms-auto flex items-center gap-1 text-primary"
                          disabled={markAll.isPending}
                          onClick={() => markAll.mutate()}
                        >
                          <CheckCheck className="size-4" />
                          {isAr ? 'قراءة الكل' : 'Mark all read'}
                        </button>
                      )}
                    </div>
                  )}
                  <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pe-1">
                    {(category==='all'||category==='messages')&&<StaffInbox compact/>}
                    {showUploads && (
                      <MaterialUploadNotifications locale={locale} />
                    )}
                    {showPetitions && (
                      <ControlPetitionNoticeList
                        feed={petitionFeed}
                        locale={locale}
                      />
                    )}
                    {showPetitions && petitionFeed.isLoading ? (
                      <Loader2 className="mx-auto size-5 animate-spin" />
                    ) : (
                      category!=='all'&&category!=='messages'&&!(showPetitions && petitionFeed.items.length) &&
                      !(showUploads && uploadTasks.length) && (
                        <div className="space-y-3 py-10 text-center text-sm text-muted-foreground">
                          <Inbox className="mx-auto size-7" />
                          <p>
                            {activeTab === 'unread' && category !== 'uploads'
                              ? isAr
                                ? 'لا توجد إشعارات غير مقروءة'
                                : 'No unread notifications'
                              : isAr
                                ? 'لا توجد إشعارات'
                                : 'No notifications'}
                          </p>
                        </div>
                      )
                    )}
                  </div>
                  <Link href={`/${locale}/admin/notifications?tab=staff`} onClick={()=>setIsNotificationsOpen(false)} className="flex shrink-0 min-h-11 items-center justify-center gap-2 rounded-squircle bg-primary/10 text-sm text-primary"><ExternalLink className="size-4"/>{isAr?'مركز الإشعارات':'Notification center'}</Link>
                </>
              )}
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
