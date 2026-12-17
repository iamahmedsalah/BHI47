'use client';

import { RetryState } from "@/components/ui/retry-state";
import React, { Suspense, useMemo, useState } from 'react';
import Image from 'next/image';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import {
  ArrowRight,
  Eye,
  FileSpreadsheet,
  LifeBuoy,
  Loader2,
  Lock,
  MessageSquareReply,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Trash2,
  ZoomIn,
  Phone,
  Mail,
  CreditCard,
  Building,
  User,
  Copy,
} from 'lucide-react';
import { toast } from 'sonner';

import { getApiErrorMessage } from '@/lib/api';
import { isQueryTimeout } from '@/lib/query-retry-policy';
import { useAuth } from '@/providers/auth-provider';
import { PermissionGuard } from '@/components/ui/permission-guard';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ImageLightbox } from '@/components/ui/image-lightbox';
import { cn } from '@/lib/cn';
import { Checkbox } from '@/components/ui/checkbox';
import { TableEmpty, TableLoading } from '@/components/ui/data-table-shell';
import {
  complaintKeys,
  getComplaintSettings,
  getAdminComplaint,
  listAdminComplaints,
  listAdminComplaintStats,
  listAssignableStaff,
  replyToComplaint,
  updateComplaint,
  updateComplaintSettings,
  deleteComplaint,
  bulkDeleteComplaints,
  clearAllComplaints,
  type Complaint,
  type ComplaintListItem,
  type ComplaintPriority,
  type ComplaintStatus,
  type ComplaintType,
  type ComplaintSettingsUpdate,
} from '@/features/complaints/api';
import { Badge } from '@/components/ui/badge';
import { AdminActionGroup } from '@/components/admin/action-group';
import { PageTitleBanner } from '@/components/ui/page-title-banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CustomDropdown } from '@/components/ui/custom-dropdown';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageSkeletonLoader } from '@/components/ui/page-suspense-fallback';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { useTableState } from '@/hooks/use-table-state';
import { ComplaintSearchInput } from '@/features/complaints/components/complaint-search-input';
import { ComplaintPagination } from '@/features/complaints/components/complaint-pagination';
import { DatePicker } from '@/components/ui/date-picker';
import { printElement, downloadExcel } from '@/lib/utils';
import { formatStaffDisplayName, getLocalizedStaffRawName, getStaffRoleLabel } from '@student-portal/shared';
import { ComplaintKpiCards } from '@/features/complaints/components/complaint-kpi-cards';
import { ComplaintSettingsPanel } from '@/features/complaints/components/complaint-settings-panel';



const statusLabels: Record<string, string> = {
  new: 'جديد',
  open: 'قيد الانتظار',
  in_review: 'قيد المراجعة',
  in_progress: 'جاري العمل',
  resolved: 'تم الحل',
  closed: 'مغلق',
};

const statusLabelsEn: Record<string, string> = {
  new: 'New',
  open: 'Pending',
  in_review: 'In Review',
  in_progress: 'In Progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

function formatStatus(rawStatus?: string, locale?: string): string {
  if (!rawStatus) return '';
  const isAr = locale === 'ar';
  if (isAr) {
    return statusLabels[rawStatus] || rawStatus;
  }
  return statusLabelsEn[rawStatus] || rawStatus.replace('_', ' ');
}

const priorityLabels: Record<ComplaintPriority, string> = {
  low: 'منخفضة',
  medium: 'عادية',
  high: 'عالية',
  urgent: 'عاجلة',
};

const priorityLabelsEn: Record<ComplaintPriority, string> = {
  low: 'Low',
  medium: 'Normal',
  high: 'High',
  urgent: 'Urgent',
};

const typeLabels: Record<ComplaintType, string> = {
  complaint: 'شكوى',
  technical_issue: 'عطل فني',
  academic: 'أكاديمية',
  financial: 'مالية',
  facility: 'خدمات ومرافق',
  other: 'أخرى',
};

const assignmentGroups = [
  'شؤون الطلاب',
  'الدعم الفني',
  'المالية',
  'الكنترول',
  'الإرشاد الأكاديمي',
];

const groupTranslations: Record<string, string> = {
  'شؤون الطلاب': 'Student Affairs',
  'الدعم الفني': 'Technical Support',
  'المالية': 'Financial Department',
  'الكنترول': 'Control Room',
  'الإرشاد الأكاديمي': 'Academic Advising',
  student_affairs: 'Student Affairs',
  technical_support: 'Technical Support',
  finance: 'Financial Department',
  control: 'Control Room',
  academic_advising: 'Academic Advising',
};

const departmentLabelsAr: Record<string, string> = {
  student_affairs: 'شؤون الطلاب',
  technical_support: 'الدعم الفني',
  finance: 'المالية',
  control: 'الكنترول',
  academic_advising: 'الإرشاد الأكاديمي',
  'شؤون الطلاب': 'شؤون الطلاب',
  'الدعم الفني': 'الدعم الفني',
  'المالية': 'المالية',
  'الكنترول': 'الكنترول',
  'الإرشاد الأكاديمي': 'الإرشاد الأكاديمي',
};

const departmentLabelsEn: Record<string, string> = {
  student_affairs: 'Student Affairs',
  technical_support: 'Technical Support',
  finance: 'Financial Department',
  control: 'Control Room',
  academic_advising: 'Academic Advising',
  'شؤون الطلاب': 'Student Affairs',
  'الدعم الفني': 'Technical Support',
  'المالية': 'Financial Department',
  'الكنترول': 'Control Room',
  'الإرشاد الأكاديمي': 'Academic Advising',
};

function formatDepartment(dept?: string, locale?: string): string {
  if (!dept) return '';
  const isAr = locale === 'ar';
  if (isAr) {
    return departmentLabelsAr[dept] || dept;
  }
  return departmentLabelsEn[dept] || dept.replace(/_/g, ' ');
}

function formatStudentDisplayName(
  ticket?: { requesterName?: string; studentName?: string; studentNameAr?: string },
  locale?: string,
): string {
  if (!ticket) return '';
  const isAr = locale === 'ar';
  const hasArabic = (str?: string) => Boolean(str && /[\u0600-\u06FF]/.test(str));
  const names = [ticket.studentNameAr, ticket.requesterName, ticket.studentName].filter(Boolean) as string[];

  if (isAr) {
    const arabicName = names.find((n) => hasArabic(n));
    return arabicName || ticket.studentName || ticket.requesterName || '';
  }
  const englishName = names.find((n) => !hasArabic(n));
  return englishName || ticket.studentName || ticket.requesterName || '';
}

const statusWorkflow: ComplaintStatus[] = ['open', 'in_review', 'in_progress', 'resolved', 'closed'];

function formatDate(value?: string, locale?: string) {
  const isAr = locale === 'ar';
  if (!value) return isAr ? 'غير محدد' : 'N/A';
  return new Date(value).toLocaleString(isAr ? 'ar-EG' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function getStatusTone(status: ComplaintStatus) {
  if (status === 'open') return 'border-amber-400/30 bg-amber-400/10 text-amber-200';
  if (status === 'in_review') return 'border-sky-400/30 bg-sky-400/10 text-sky-200';
  if (status === 'in_progress') return 'border-violet-400/30 bg-violet-400/10 text-violet-200';
  if (status === 'resolved') return 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200';
  return 'border-slate-400/30 bg-slate-400/10 text-slate-200';
}

function getPriorityTone(priority: ComplaintPriority) {
  if (priority === 'urgent') return 'border-red-400/40 bg-red-500/15 text-red-200';
  if (priority === 'high') return 'border-orange-400/40 bg-orange-500/15 text-orange-200';
  if (priority === 'medium') return 'border-cyan-400/30 bg-cyan-500/10 text-cyan-200';
  return 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200';
}

function StatusPill({ status, locale }: { status: ComplaintStatus; locale?: string }) {
  const isAr = locale === 'ar';
  return (
    <span className={cn('inline-flex rounded-squircle border px-2.5 py-1 text-xs font-semibold', getStatusTone(status))}>
      {isAr ? statusLabels[status] : statusLabelsEn[status]}
    </span>
  );
}

function PriorityPill({ priority, locale }: { priority: ComplaintPriority; locale?: string }) {
  const isAr = locale === 'ar';
  return (
    <span className={cn('inline-flex rounded-squircle border px-2.5 py-1 text-xs font-semibold', getPriorityTone(priority))}>
      {isAr ? priorityLabels[priority] : priorityLabelsEn[priority]}
    </span>
  );
}

const complaintFilterDefaults = {
  status: 'all', type: 'all', priority: 'all', assignedGroup: 'all',
  assignedStaffId: 'all', dateFrom: '', dateTo: '',
};

function AdminComplaintsContent() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const params = useParams();
  const locale = params.locale as string;
  const canManageSettings = user?.role === 'admin' || Boolean(user?.permissions?.includes('complaints.manage_settings'));


  const {
    filters: {
      status,
      type,
      priority,
      assignedGroup,
      assignedStaffId,
      dateFrom,
      dateTo,
    },
    search, page, limit, setPage, setLimit, setSearch, setFilter,
    selectedKeys: selectedTicketIds,
    setSelectedKeys: setSelectedTicketIds,
    resetAll: resetAdminFilters,
  } = useTableState({ defaultFilters: complaintFilterDefaults, defaultLimit: 20 });
  const setAdminFilter = (key: string, value: string) => {
    if (key === 'search') setSearch(value);
    else setFilter(key as keyof typeof complaintFilterDefaults, value);
  };

  const [targetStudentCode, setTargetStudentCode] = useState('');

  const searchParams = useSearchParams();
  const ticketParam = searchParams ? searchParams.get('ticket') : null;

  const detailsText = useTranslations('complaintDetails');
  const [selectedTicketOverride, setSelectedTicketOverride] = useState<Complaint | null | 'CLOSED'>(null);
  const [openedTicketId, setOpenedTicketId] = useState<string | null>(null);
  const [replyMessage, setReplyMessage] = useState('');
  const [internalNote, setInternalNote] = useState('');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [clearAllDialogOpen, setClearAllDialogOpen] = useState(false);
  const [clearAllConfirmText, setClearAllConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  const complaintListParams = {
    page,
    limit,
    search: search.trim() || ticketParam || undefined,
    status: status !== 'all' ? status : undefined,
    type: type !== 'all' ? type : undefined,
    priority: priority !== 'all' ? priority : undefined,
    assignedGroup: assignedGroup !== 'all' ? assignedGroup : undefined,
    assignedStaffId: assignedStaffId !== 'all' ? assignedStaffId : undefined,
    dateFrom: dateFrom && Number.isFinite(Date.parse(dateFrom)) ? new Date(dateFrom).toISOString() : undefined,
    dateTo: dateTo && Number.isFinite(Date.parse(dateTo)) ? new Date(dateTo).toISOString() : undefined,
  };

  const complaintsQuery = useQuery({
    queryKey: complaintKeys.adminList(complaintListParams),
    queryFn: async ({ signal }) => {
      return listAdminComplaints(complaintListParams, signal);
    },
    placeholderData: keepPreviousData,
  });

  const statsQuery = useQuery({
    queryKey: complaintKeys.stats(),
    queryFn: ({ signal }) => listAdminComplaintStats(signal),
  });

  const settingsQuery = useQuery({
    queryKey: complaintKeys.settings(),
    queryFn: ({ signal }) => getComplaintSettings(signal),
    enabled: canManageSettings,
  });

  const assigneesQuery = useQuery({
    queryKey: complaintKeys.assignees(),
    queryFn: ({ signal }) => listAssignableStaff(signal),
  });

  const complaints = useMemo(() => complaintsQuery.data?.items ?? [], [complaintsQuery.data?.items]);
  const total = complaintsQuery.data?.total ?? 0;
  React.useEffect(() => {
    if (complaintsQuery.data && !complaintsQuery.isPlaceholderData && page > Math.max(1, complaintsQuery.data.totalPages)) {
      setPage(Math.max(1, complaintsQuery.data.totalPages));
    }
  }, [complaintsQuery.data, complaintsQuery.isPlaceholderData, page, setPage]);
  const settings = settingsQuery.data ?? null;
  const assignees = assigneesQuery.data ?? [];
  const staffById = useMemo(() => new Map(
    (assigneesQuery.data ?? []).map((staff) => [staff._id, staff]),
  ), [assigneesQuery.data]);

  const staffName = (id?: string, name?: string, nameAr?: string, nameEn?: string) =>
    ((nameAr || nameEn) && getLocalizedStaffRawName({ name, nameAr, nameEn }, locale)) ||
    formatStaffDisplayName(id ? staffById.get(id) : undefined, locale) || name;

  const assigneeName = (ticket: ComplaintListItem) =>
    staffName(ticket.assignedStaffId, ticket.assignedStaffName, ticket.assignedStaffNameAr, ticket.assignedStaffNameEn);

  const detailId = selectedTicketOverride === 'CLOSED' ? null :
    openedTicketId ?? complaints.find((ticket) => ticket.ticketNumber === ticketParam)?._id ?? null;
  const detailQuery = useQuery({
    queryKey: complaintKeys.detail(detailId ?? ''),
    queryFn: ({ signal }) => getAdminComplaint(detailId!, signal),
    enabled: Boolean(detailId) && !selectedTicketOverride,
    retry: false,
  });
  const selectedTicket = selectedTicketOverride === 'CLOSED' ? null :
    selectedTicketOverride ?? detailQuery.data ?? null;
  const openingTicket = Boolean(detailId) && !selectedTicketOverride && detailQuery.isPending;
  const setSelectedTicket = (ticket: Complaint | ComplaintListItem | null) => {
    if (ticket && !('description' in ticket)) {
      setOpenedTicketId(ticket._id);
      setSelectedTicketOverride(null);
    } else {
      setOpenedTicketId(null);
      setSelectedTicketOverride(ticket ?? 'CLOSED');
    }
  };

  const stats = useMemo(() => {
    const summary = statsQuery.data;
    const avgMs = summary?.avgResolutionMs ?? 0;

    const avgHours = avgMs ? Math.max(1, Math.round(avgMs / 3_600_000)) : 0;

    return {
      total: summary?.total ?? 0,
      open: summary?.open ?? 0,
      review: summary?.review ?? 0,
      working: summary?.working ?? 0,
      resolved: summary?.resolved ?? 0,
      technical: summary?.technical ?? 0,
      complaints: summary?.complaints ?? 0,
      high: summary?.high ?? 0,
      avgResolution: avgHours ? (locale === 'ar' ? `${avgHours} ساعة` : `${avgHours} hours`) : (locale === 'ar' ? 'غير متاح' : 'N/A'),
    };
  }, [statsQuery.data, locale]);

  const updateCachesAfterTicket = (ticket: Complaint) => {
    queryClient.setQueryData(complaintKeys.detail(ticket._id), ticket);
    setSelectedTicketOverride((current) => current && current !== 'CLOSED' && current._id === ticket._id ? ticket : current);
    void queryClient.invalidateQueries({ queryKey: complaintKeys.adminLists() });
    void queryClient.invalidateQueries({ queryKey: complaintKeys.stats() });
  };

  const settingsMutation = useMutation({
    mutationFn: updateComplaintSettings,
    onMutate: () => queryClient.cancelQueries({ queryKey: complaintKeys.settings() }),
    onSuccess: (updated) => {
      queryClient.setQueryData(complaintKeys.settings(), updated);
      void queryClient.invalidateQueries({ queryKey: complaintKeys.publicSettings() });
    },
  });

  const handleUpdateSettings = async (updates: ComplaintSettingsUpdate) => {
    if (!settings || !canManageSettings || settingsMutation.isPending) return false;
    try {
      await settingsMutation.mutateAsync(updates);
      toast.success(isAr ? 'تم حفظ إعدادات استقبال الشكاوى' : 'Complaint intake settings saved');
      return true;
    } catch (error) {
      void queryClient.invalidateQueries({ queryKey: complaintKeys.settings() });
      toast.error(getApiErrorMessage(error, isAr ? 'تعذر تحديث إعدادات استقبال الشكاوى' : 'Could not update complaint intake settings'));
      return false;
    }
  };

  const handleStudentCodeStatus = async (deactivate: boolean) => {
    if (!settings || !targetStudentCode.trim() || !canManageSettings) return;
    const targetCode = targetStudentCode.trim();
    const currentCodes = settings.blacklistedStudentCodes ?? [];
    const nextCodes = deactivate
      ? Array.from(new Set([...currentCodes, targetCode]))
      : currentCodes.filter((code) => code !== targetCode);

    if (await handleUpdateSettings({ blacklistedStudentCodes: nextCodes })) setTargetStudentCode('');
  };

  const patchTicket = async (ticketId: string, payload: Record<string, string | undefined>) => {
    setDrawerLoading(true);
    try {
      const ticket = await updateComplaint(ticketId, payload);
      updateCachesAfterTicket(ticket);
      toast.success(
        isAr
          ? 'تم تحديث التذكرة وإرسال الإشعارات اللازمة'
          : 'Ticket updated and notifications sent successfully',
      );
    } catch (error) {
      toast.error(
        getApiErrorMessage(
          error,
          isAr ? 'تعذر تحديث التذكرة' : 'Failed to update ticket',
        ),
      );
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleDeleteTicket = async (ticketId: string) => {
    const toastId = toast.loading(isAr ? 'جاري حذف الشكوى...' : 'Deleting complaint...');
    try {
      await deleteComplaint(ticketId);
      toast.success(isAr ? 'تم حذف الشكوى بنجاح' : 'Complaint deleted successfully', { id: toastId });
      setSelectedTicketIds(selectedTicketIds.filter((id) => id !== ticketId));
      if (selectedTicket?._id === ticketId) {
        setSelectedTicket(null);
      }
      void queryClient.invalidateQueries({ queryKey: complaintKeys.adminLists() });
      void queryClient.invalidateQueries({ queryKey: complaintKeys.stats() });
    } catch (err) {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل حذف الشكوى' : 'Failed to delete complaint'), { id: toastId });
    }
  };

  const handleBulkDelete = async () => {
    if (selectedTicketIds.length === 0) return;
    const toastId = toast.loading(isAr ? 'جاري حذف الشكاوى المحددة...' : 'Deleting selected complaints...');
    try {
      await bulkDeleteComplaints(selectedTicketIds);
      toast.success(isAr ? 'تم حذف الشكاوى المحددة بنجاح' : 'Selected complaints deleted successfully', { id: toastId });
      setSelectedTicketIds([]);
      void queryClient.invalidateQueries({ queryKey: complaintKeys.adminLists() });
      void queryClient.invalidateQueries({ queryKey: complaintKeys.stats() });
    } catch (err) {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل حذف الشكاوى' : 'Failed to delete complaints'), { id: toastId });
    }
  };

  const handleClearAll = async () => {
    setIsDeleting(true);
    const toastId = toast.loading(isAr ? 'جاري مسح كافة الشكاوى...' : 'Clearing all complaints...');
    try {
      await clearAllComplaints();
      toast.success(isAr ? 'تم مسح وتفريغ كافة الشكاوى بنجاح' : 'All complaints cleared successfully', { id: toastId });
      setSelectedTicketIds([]);
      setClearAllDialogOpen(false);
      setClearAllConfirmText('');
      void queryClient.invalidateQueries({ queryKey: complaintKeys.adminLists() });
      void queryClient.invalidateQueries({ queryKey: complaintKeys.stats() });
    } catch (err) {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل مسح الشكاوى' : 'Failed to clear complaints'), { id: toastId });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleReply = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedTicket || !replyMessage.trim()) return;

    setDrawerLoading(true);
    try {
      const ticket = await replyToComplaint(selectedTicket._id, replyMessage.trim());
      setReplyMessage('');
      updateCachesAfterTicket(ticket);
      toast.success(isAr ? 'تم إرسال الرد للطالب' : 'Reply sent to student');
    } catch (error) {
      toast.error(getApiErrorMessage(error, isAr ? 'تعذر إرسال الرد' : 'Failed to send reply'));
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleInternalNote = async () => {
    if (!selectedTicket || !internalNote.trim()) return;
    await patchTicket(selectedTicket._id, { internalNote: internalNote.trim() });
    setInternalNote('');
  };

  const resetFilters = () => {
    resetAdminFilters();
  };


  const exportExcelReport = () => {
    const isAr = locale === 'ar';
    const headers = isAr 
      ? ['رقم التذكرة', 'النوع', 'الموضوع', 'اسم الطالب', 'كود الطالب', 'الأولوية', 'الحالة', 'المسؤول', 'تاريخ الإنشاء', 'آخر تحديث']
      : ['Ticket Number', 'Type', 'Subject', 'Student Name', 'Student Code', 'Priority', 'Status', 'Assignee', 'Created At', 'Last Update'];
    const data = complaints.map((ticket) => ({
      ticketNumber: ticket.ticketNumber,
      type: isAr ? typeLabels[ticket.type] : ticket.type.replace('_', ' '),
      title: ticket.title,
      studentName: ticket.studentName,
      studentCode: ticket.studentCode,
      priority: isAr ? priorityLabels[ticket.priority] : priorityLabelsEn[ticket.priority],
      status: isAr ? statusLabels[ticket.status] : statusLabelsEn[ticket.status],
      assignee: assigneeName(ticket) || (ticket.assignedGroup ? (isAr ? ticket.assignedGroup : (groupTranslations[ticket.assignedGroup] || ticket.assignedGroup)) : '') || (isAr ? '' : 'Unassigned'),
      createdAt: formatDate(ticket.createdAt, locale),
      updatedAt: formatDate(ticket.updatedAt, locale),
    }));
    downloadExcel(data, headers, isAr ? `تقرير_الشكاوى_${new Date().toISOString().slice(0,10)}` : `complaints_report_${new Date().toISOString().slice(0,10)}`);
  };

  const exportCsv = () => {
    const rows = [
      ['ticket', 'type', 'title', 'student', 'studentCode', 'priority', 'status', 'assignedStaff', 'createdAt', 'updatedAt'],
      ...complaints.map((ticket) => [
        ticket.ticketNumber,
        typeLabels[ticket.type],
        ticket.title,
        ticket.studentName,
        ticket.studentCode,
        priorityLabels[ticket.priority],
        statusLabels[ticket.status],
        assigneeName(ticket) || ticket.assignedGroup || '',
        ticket.createdAt,
        ticket.updatedAt,
      ]),
    ];
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',')).join('\n');
    const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `complaints-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success('تم تجهيز ملف التصدير');
  };

  const isAr = locale === 'ar';
  const reportActionClass = 'border-border bg-card text-foreground/70 transition-all duration-300 hover:border-primary/30 hover:bg-accent/10 hover:text-foreground';

  return (
    <div className="space-y-6 p-2 md:p-6 animate-fade-in" dir={isAr ? "rtl" : "ltr"}>
      {openingTicket && <div role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{detailsText('loading')}</div>}
      {detailId && !selectedTicketOverride && detailQuery.isError && (
        <div className="flex flex-col items-center"><RetryState
          compact
          message={detailsText(isQueryTimeout(detailQuery.error) ? 'timeout' : 'failed')}
          error={detailQuery.error}
          retrying={detailQuery.isFetching}
          onRetry={() => detailQuery.refetch()}
        /><Button variant="ghost" onClick={() => setSelectedTicket(null)}>{detailsText('cancel')}</Button></div>
      )}
      <PageTitleBanner
        eyebrow={isAr ? 'مركز إدارة البلاغات' : 'Complaints Center'}
        title={isAr ? 'الشكاوى والأعطال' : 'Complaints & Maintenance'}
        subtitle={isAr ? 'إدارة بلاغات الطلاب ومتابعة حالات الشكاوى والأعطال الفنية.' : 'Manage student tickets, complaints, and technical issues.'}
        icon={<LifeBuoy className="size-5" />}
      />
      <AdminActionGroup rtl={isAr} actions={[
        {
          id: 'excel',
          label: isAr ? 'تصدير Excel' : 'Export Excel',
          icon: <FileSpreadsheet />,
          size: 'default',
          className: reportActionClass,
          onSelect: exportExcelReport,
        },
        {
          id: 'csv',
          label: isAr ? 'تصدير CSV' : 'Export CSV',
          icon: <FileSpreadsheet />,
          size: 'default',
          className: reportActionClass,
          onSelect: exportCsv,
        },
        {
          id: 'print',
          label: isAr ? 'طباعة التقرير' : 'Print Report',
          icon: <Printer />,
          size: 'default',
          className: reportActionClass,
          onSelect: () => printElement('printable-complaints-list', isAr ? 'تقرير الشكاوى والأعطال' : 'Complaints Report'),
        },
        {
          id: 'refresh',
          label: isAr ? 'تحديث' : 'Refresh',
          icon: <RefreshCw className={complaintsQuery.isFetching ? 'animate-spin' : undefined} />,
          shortcut: true,
          size: 'default',
          className: reportActionClass,
          onSelect: () => void complaintsQuery.refetch(),
        },
        canManageSettings && {
          id: 'clear',
          label: isAr ? 'مسح كافة الشكاوى' : 'Clear All Complaints',
          icon: <Trash2 />,
          size: 'default',
          variant: 'destructive',
          className: 'bg-rose-600/90 text-xs font-semibold text-white hover:bg-rose-600',
          onSelect: () => {
            setClearAllConfirmText('');
            setClearAllDialogOpen(true);
          },
        },
      ]} />

      {canManageSettings && (
        <ComplaintSettingsPanel
          settings={settings}
          isUpdating={settingsMutation.isPending}
          handleUpdateSettings={handleUpdateSettings}
          targetStudentCode={targetStudentCode}
          setTargetStudentCode={setTargetStudentCode}
          handleStudentCodeStatus={handleStudentCodeStatus}
          isAr={isAr}
          locale={locale}
        />
      )}

      {statsQuery.isError ? <RetryState
        compact
        message={detailsText('statsFailed')}
        error={statsQuery.error}
        retrying={statsQuery.isFetching}
        onRetry={() => statsQuery.refetch()}
      /> : <ComplaintKpiCards stats={stats} total={complaints.length} isAr={isAr} />}

      <Card className="border-border/70 bg-card/90 p-4 shadow-(--shadow-glow)">
        <div className="grid gap-3 lg:grid-cols-[1.4fr_repeat(6,minmax(0,1fr))_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute inset-s-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <ComplaintSearchInput value={search || ticketParam || ''} onValueChange={setSearch} placeholder={isAr ? 'بحث برقم التذكرة أو الطالب أو الموضوع' : 'Search by ticket, student, or subject'} className="ps-10" />
          </div>
          <Select value={type} onValueChange={(value) => setAdminFilter('type', value)}>
            <SelectTrigger><SelectValue placeholder={isAr ? 'النوع' : 'Type'} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{isAr ? 'كل الأنواع' : 'All Types'}</SelectItem>
              <SelectItem value="complaint">{isAr ? 'شكوى' : 'Complaint'}</SelectItem>
              <SelectItem value="technical_issue">{isAr ? 'عطل فني' : 'Technical Issue'}</SelectItem>
              <SelectItem value="academic">{isAr ? 'أكاديمية' : 'Academic'}</SelectItem>
              <SelectItem value="financial">{isAr ? 'مالية' : 'Financial'}</SelectItem>
              <SelectItem value="facility">{isAr ? 'مرافق' : 'Facility'}</SelectItem>
              <SelectItem value="other">{isAr ? 'أخرى' : 'Other'}</SelectItem>
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={(value) => setAdminFilter('status', value)}>
            <SelectTrigger><SelectValue placeholder={isAr ? 'الحالة' : 'Status'} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{isAr ? 'كل الحالات' : 'All Statuses'}</SelectItem>
              {statusWorkflow.map((item) => (
                <SelectItem key={item} value={item}>
                  {isAr ? statusLabels[item] : item.replace('_', ' ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={priority} onValueChange={(value) => setAdminFilter('priority', value)}>
            <SelectTrigger><SelectValue placeholder={isAr ? 'الأولوية' : 'Priority'} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{isAr ? 'كل الأولويات' : 'All Priorities'}</SelectItem>
              {(['low', 'medium', 'high', 'urgent'] as ComplaintPriority[]).map((item) => (
                <SelectItem key={item} value={item}>
                  {isAr ? priorityLabels[item] : item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DatePicker value={dateFrom} onChange={(val) => setAdminFilter('dateFrom', val)} placeholder={isAr ? 'من تاريخ' : 'Date From'} locale={locale} />
          <DatePicker value={dateTo} onChange={(val) => setAdminFilter('dateTo', val)} placeholder={isAr ? 'إلى تاريخ' : 'Date To'} locale={locale} />
          <Select value={assignedGroup} onValueChange={(value) => setAdminFilter('assignedGroup', value)}>
            <SelectTrigger><SelectValue placeholder={isAr ? 'القسم' : 'Department'} /></SelectTrigger>
            <SelectContent>
               <SelectItem value="all">{isAr ? 'كل الأقسام' : 'All Departments'}</SelectItem>
              {assignmentGroups.map((group) => <SelectItem key={group} value={group} className="cursor-pointer">{isAr ? group : (groupTranslations[group] || group)}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={resetFilters} className="gap-2 cursor-pointer border-border bg-surface/50 rounded-squircle hover:bg-surface/70 focus:ring-1 focus:ring-primary h-10 px-3.5">
            {isAr ? 'مسح' : 'Clear'}
            <RotateCcw className="h-4 w-4" />
          </Button>
        </div>
      </Card>

      {complaintsQuery.isFetching && !complaintsQuery.isLoading && <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{detailsText('listUpdating')}</div>}
      <Card aria-busy={complaintsQuery.isFetching} inert={complaintsQuery.isPlaceholderData} className="overflow-hidden border-border/70 bg-card/90 shadow-(--shadow-glow)">
        {canManageSettings && selectedTicketIds.length > 0 && (
          <div className="flex flex-col gap-2 border-b border-border/80 bg-primary/10 px-6 py-3 transition-all animate-in fade-in slide-in-from-top-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs font-semibold text-foreground">
              {isAr ? `تم تحديد ${selectedTicketIds.length} من البلاغات` : `Selected ${selectedTicketIds.length} tickets`}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {selectedTicketIds.length === 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const t = complaints.find((x) => x._id === selectedTicketIds[0]);
                    if (t) setSelectedTicket(t);
                  }}
                  className="gap-1.5 cursor-pointer text-xs"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {isAr ? 'عرض التفاصيل / الرد' : 'View Details / Reply'}
                </Button>
              )}
              <ConfirmDialog
                trigger={
                  <Button
                    size="sm"
                    variant="destructive"
                    className="gap-1.5 cursor-pointer text-xs disabled:cursor-not-allowed"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {isAr ? 'إغلاق المحدد' : 'Close Selected'}
                  </Button>
                }
                title={isAr ? 'إغلاق البلاغات المحددة' : 'Close Selected Tickets'}
                description={isAr ? 'هل أنت متأكد من إغلاق البلاغات المحددة؟' : 'Are you sure you want to close the selected tickets?'}
                confirmLabel={isAr ? 'إغلاق' : 'Close'}
                cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
                onConfirm={async () => {
                  const toastId = toast.loading(isAr ? 'جاري إغلاق البلاغات...' : 'Closing tickets...');
                  try {
                    await Promise.all(
                      selectedTicketIds.map((id) =>
                        updateComplaint(id, { status: 'closed' }),
                      ),
                    );
                    toast.success(isAr ? 'تم إغلاق البلاغات المحددة بنجاح' : 'Selected tickets closed successfully', { id: toastId });
                    setSelectedTicketIds([]);
                    void queryClient.invalidateQueries({ queryKey: complaintKeys.adminLists() });
                    void queryClient.invalidateQueries({ queryKey: complaintKeys.stats() });
                  } catch {
                    toast.error(isAr ? 'فشل إغلاق بعض البلاغات' : 'Failed to close some tickets', { id: toastId });
                  }
                }}
              />
              {canManageSettings && (
                <ConfirmDialog
                  trigger={
                    <Button
                      size="sm"
                      variant="destructive"
                      className="gap-1.5 cursor-pointer text-xs bg-rose-600 hover:bg-rose-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {isAr ? `حذف المحدد (${selectedTicketIds.length})` : `Delete Selected (${selectedTicketIds.length})`}
                    </Button>
                  }
                  title={isAr ? 'حذف البلاغات المحددة' : 'Delete Selected Complaints'}
                  description={
                    isAr
                      ? `هل أنت متأكد من حذف ${selectedTicketIds.length} شكوى محددة نهائياً من قاعدة البيانات؟ لا يمكن التراجع عن هذا الإجراء.`
                      : `Are you sure you want to permanently delete ${selectedTicketIds.length} selected complaints? This action cannot be undone.`
                  }
                  confirmLabel={isAr ? 'تأكيد الحذف' : 'Confirm Delete'}
                  cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
                  onConfirm={handleBulkDelete}
                />
              )}
            </div>
          </div>
        )}

        <div id="printable-complaints-list" className="hidden overflow-x-auto lg:block">
          <table className="w-full min-w-275 text-sm">
            <thead className="border-b border-border bg-surface/70 text-xs text-muted-foreground">
              <tr>
                {canManageSettings && (
                  <th className="w-12 px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={complaints.length > 0 && selectedTicketIds.length === complaints.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedTicketIds(complaints.map((c) => c._id));
                        } else {
                          setSelectedTicketIds([]);
                        }
                      }}
                      className="appearance-none h-4 w-4 rounded-full border border-border bg-surface checked:bg-primary checked:border-primary cursor-pointer transition-all relative checked:after:content-[''] checked:after:absolute checked:after:w-2 checked:after:h-2 checked:after:bg-white checked:after:rounded-full checked:after:top-1/2 checked:after:left-1/2 checked:after:-translate-x-1/2 checked:after:-translate-y-1/2 focus:outline-none"
                    />
                  </th>
                )}
                {(isAr
                  ? ['رقم التذكرة', 'النوع', 'الطالب', 'كود الطالب', 'الأولوية', 'الحالة', 'الموظف المسؤول', 'تاريخ الإنشاء', 'آخر تحديث', 'الإجراءات']
                  : ['Ticket Number', 'Type', 'Student', 'Student Code', 'Priority', 'Status', 'Assigned Staff', 'Created At', 'Last Update', 'Actions']
                ).map((header) => (
                  <th key={header} className="px-4 py-3 text-start font-semibold">{header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {complaintsQuery.isLoading ? (
                <tr><td colSpan={canManageSettings ? 11 : 10} className="px-4 py-12 text-center text-muted-foreground"><Loader2 className="mx-auto h-6 w-6 animate-spin text-primary" /></td></tr>
              ) : complaintsQuery.isError && complaints.length === 0 ? (
                <tr><td colSpan={canManageSettings ? 11 : 10} className="px-4 py-12 text-center text-muted-foreground">{detailsText('listFailed')}</td></tr>
              ) : complaints.length === 0 ? (
                <tr><td colSpan={canManageSettings ? 11 : 10} className="px-4 py-12 text-center text-muted-foreground">{isAr ? 'لا توجد بلاغات مطابقة.' : 'No matching complaints found.'}</td></tr>
              ) : (
                complaints.map((ticket) => (
                  <tr
                    key={ticket._id}
                    className={cn(
                      "border-b border-border/60 transition-colors hover:bg-surface/40",
                      selectedTicketIds.includes(ticket._id) && "bg-primary/5 hover:bg-primary/10"
                    )}
                  >
                    {canManageSettings && (
                      <td className="w-12 px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={selectedTicketIds.includes(ticket._id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedTicketIds([...selectedTicketIds, ticket._id]);
                            } else {
                              setSelectedTicketIds(selectedTicketIds.filter((id) => id !== ticket._id));
                            }
                          }}
                          className="appearance-none h-4 w-4 rounded-full border border-border bg-surface checked:bg-primary checked:border-primary cursor-pointer transition-all relative checked:after:content-[''] checked:after:absolute checked:after:w-2 checked:after:h-2 checked:after:bg-white checked:after:rounded-full checked:after:top-1/2 checked:after:left-1/2 checked:after:-translate-x-1/2 checked:after:-translate-y-1/2 focus:outline-none"
                        />
                      </td>
                    )}
                    <td
                      className="px-4 py-4 font-mono font-bold text-primary hover:underline cursor-pointer"
                      onClick={() => setSelectedTicket(ticket)}
                    >
                      {ticket.ticketNumber}
                    </td>
                    <td className="px-4 py-4"><Badge variant="outline" className="rounded-squircle">{isAr ? typeLabels[ticket.type] : ticket.type.replace('_', ' ')}</Badge></td>
                    <td className="px-4 py-4 text-foreground font-medium">
                      {formatStudentDisplayName(ticket, locale)}
                    </td>
                    <td className="px-4 py-4 font-mono text-muted-foreground">{ticket.studentCode}</td>
                    <td className="px-4 py-4"><PriorityPill priority={ticket.priority} locale={locale} /></td>
                    <td className="px-4 py-4"><StatusPill status={ticket.status} locale={locale} /></td>
                    <td className="px-4 py-4 text-muted-foreground">{assigneeName(ticket) || (ticket.assignedGroup ? (isAr ? ticket.assignedGroup : (groupTranslations[ticket.assignedGroup] || ticket.assignedGroup)) : '') || (isAr ? 'غير معين' : 'Unassigned')}</td>
                    <td className="px-4 py-4 text-xs text-muted-foreground">{formatDate(ticket.createdAt, locale)}</td>
                    <td className="px-4 py-4 text-xs text-muted-foreground">{formatDate(ticket.updatedAt, locale)}</td>
                    <td className="px-4 py-4">
                      <div className="flex items-center gap-1.5">
                        <CustomDropdown
                          value={ticket.status}
                          ariaLabel={isAr ? 'تغيير حالة التذكرة' : 'Change ticket status'}
                          className="h-8 w-28 text-xs"
                          options={statusWorkflow.map((item) => ({
                            value: item,
                            label: isAr ? statusLabels[item] : statusLabelsEn[item],
                          }))}
                          onValueChange={(val) => patchTicket(ticket._id, { status: val as ComplaintStatus })}
                        />
                        {canManageSettings && (
                          <ConfirmDialog
                            trigger={
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-8 w-8 p-0 text-muted-foreground hover:text-rose-500 cursor-pointer"
                                title={isAr ? 'حذف الشكوى' : 'Delete Complaint'}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            }
                            title={isAr ? 'حذف الشكوى' : 'Delete Complaint'}
                            description={
                              isAr
                                ? `هل أنت متأكد من حذف الشكوى #${ticket.ticketNumber} نهائياً؟`
                                : `Are you sure you want to delete complaint #${ticket.ticketNumber} permanently?`
                            }
                            confirmLabel={isAr ? 'حذف نهائي' : 'Delete'}
                            cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
                            onConfirm={() => handleDeleteTicket(ticket._id)}
                          />
                        )}
                      </div>
                      <div className="hidden">
                      <Select
                        value={ticket.status}
                        onValueChange={(val) => patchTicket(ticket._id, { status: val as ComplaintStatus })}
                      >
                        <SelectTrigger className="h-8 w-28 border-border bg-surface/50 text-xs rounded-squircle cursor-pointer">
                          <SelectValue placeholder={isAr ? 'الحالة' : 'Status'} />
                        </SelectTrigger>
                        <SelectContent className="border-border bg-card">
                          <SelectItem value="open" className="text-xs cursor-pointer">{isAr ? 'قيد الانتظار' : 'Pending'}</SelectItem>
                          <SelectItem value="in_review" className="text-xs cursor-pointer">{isAr ? 'قيد المراجعة' : 'In Review'}</SelectItem>
                          <SelectItem value="in_progress" className="text-xs cursor-pointer">{isAr ? 'جاري العمل' : 'Working'}</SelectItem>
                          <SelectItem value="resolved" className="text-xs cursor-pointer">{isAr ? 'تم الحل' : 'Resolved'}</SelectItem>
                          <SelectItem value="closed" className="text-xs cursor-pointer">{isAr ? 'مغلق' : 'Closed'}</SelectItem>
                        </SelectContent>
                      </Select>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="space-y-2 p-2.5 lg:hidden">
          {canManageSettings && complaints.length > 0 && (
            <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 px-2 text-sm">
              <Checkbox
                checked={complaints.every((ticket) => selectedTicketIds.includes(ticket._id))
                  ? true : complaints.some((ticket) => selectedTicketIds.includes(ticket._id)) ? 'indeterminate' : false}
                onCheckedChange={(checked) => setSelectedTicketIds(checked ? complaints.map((ticket) => ticket._id) : [])}
              />
              {isAr ? 'تحديد كل الشكاوى' : 'Select all complaints'}
            </label>
          )}
          {complaintsQuery.isLoading && <TableLoading message={isAr ? 'جاري تحميل الشكاوى…' : 'Loading complaints…'} />}
          {!complaintsQuery.isLoading && !complaintsQuery.isError && complaints.length === 0 && (
            <TableEmpty message={isAr ? 'لا توجد بلاغات مطابقة.' : 'No matching complaints found.'} />
          )}
          {complaints.map((ticket) => (
            <div
              key={ticket._id}
              className="w-full min-w-0 rounded-xl border border-border bg-card p-3 text-start"
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="flex min-h-11 w-full min-w-0 flex-col justify-center rounded-squircle text-start focus-visible:outline-2 focus-visible:outline-primary"
                    onClick={() => setSelectedTicket(ticket)}
                  >
                    <bdi className="font-mono text-xs font-semibold text-primary">{ticket.ticketNumber}</bdi>
                    <span className="text-sm font-semibold text-foreground wrap-anywhere">{ticket.title}</span>
                  </button>
                  <p className="text-xs text-muted-foreground wrap-anywhere">{formatStudentDisplayName(ticket, locale)} · <bdi>{ticket.studentCode}</bdi></p>
                </div>
                {canManageSettings && (
                  <label className="grid size-11 shrink-0 cursor-pointer place-items-center">
                    <Checkbox
                      aria-label={isAr ? `تحديد الشكوى ${ticket.ticketNumber}` : `Select complaint ${ticket.ticketNumber}`}
                      checked={selectedTicketIds.includes(ticket._id)}
                      onCheckedChange={(checked) => setSelectedTicketIds((ids) => checked
                        ? [...new Set([...ids, ticket._id])] : ids.filter((id) => id !== ticket._id))}
                    />
                  </label>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <StatusPill status={ticket.status} locale={locale} />
                <Badge variant="outline">{isAr ? typeLabels[ticket.type] : ticket.type.replace('_', ' ')}</Badge>
                <PriorityPill priority={ticket.priority} locale={locale} />
                <span className="text-xs text-muted-foreground">{assigneeName(ticket) || (ticket.assignedGroup ? (isAr ? ticket.assignedGroup : (groupTranslations[ticket.assignedGroup] || ticket.assignedGroup)) : '') || (isAr ? 'غير معين' : 'Unassigned')}</span>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {complaintsQuery.isError && <RetryState
        compact
        message={
          complaintsQuery.data
            ? detailsText('staleResults')
            : isQueryTimeout(complaintsQuery.error)
              ? detailsText('timeout')
              : getApiErrorMessage(
                  complaintsQuery.error,
                  isAr ? 'تعذر تحميل الشكاوى' : 'Could not load complaints',
                )
        }
        error={complaintsQuery.error}
        retrying={complaintsQuery.isFetching}
        onRetry={() => complaintsQuery.refetch()}
      />}
      <ComplaintPagination page={page} limit={limit} total={total} totalPages={complaintsQuery.data?.totalPages ?? 0} busy={complaintsQuery.isFetching} isAr={isAr} onPage={setPage} onLimit={setLimit} />

      <Sheet open={Boolean(selectedTicket)} onOpenChange={(open) => !open && setSelectedTicket(null)}>
        <SheetContent side={isAr ? "left" : "right"} className="w-full overflow-y-auto border-border bg-[#0d1821] p-0 text-foreground sm:max-w-2xl">
          {selectedTicket && (
            <div id="printable-ticket-detail" className="space-y-5 p-5">
              <SheetHeader className="text-start">
                <SheetTitle className="flex flex-wrap items-center gap-2 text-xl">
                  <span>{selectedTicket.ticketNumber}</span>
                  <StatusPill status={selectedTicket.status} locale={locale} />
                </SheetTitle>
                <SheetDescription>{selectedTicket.title}</SheetDescription>
              </SheetHeader>

              <div className="grid gap-3 sm:grid-cols-2">
                <Card className="border-border bg-card/70 p-4 space-y-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/50 pb-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-squircle bg-primary/10 border border-primary/20 text-primary">
                        <User className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                          {isAr ? 'بيانات الطالب ومقدم البلاغ' : 'Student & Applicant Details'}
                        </p>
                        <h3 className="mt-0.5 text-base font-bold text-foreground">
                          {formatStudentDisplayName(selectedTicket, locale)}
                        </h3>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1.5 rounded-squircle border border-primary/30 bg-primary/10 px-3 py-1 text-primary shadow-xs">
                        <span className="text-[10px] font-medium text-primary/80">{isAr ? 'كود الطالب' : 'Code'}:</span>
                        <span className="font-mono text-xs font-bold" dir="ltr">{selectedTicket.studentCode}</span>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                    {/* Box 1: National ID (Full 14 Digits) */}
                    <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-secondary/30 p-3 hover:border-amber-500/30 transition-colors">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1.5">
                          <CreditCard className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          {isAr ? 'الرقم القومي' : 'National ID'}
                        </span>
                        {(selectedTicket.nationalId || selectedTicket.nationalIdMasked) && (
                          <button
                            type="button"
                            onClick={() => {
                              const idVal = selectedTicket.nationalId || selectedTicket.nationalIdMasked || '';
                              navigator.clipboard.writeText(idVal);
                              toast.success(isAr ? 'تم نسخ الرقم القومي' : 'National ID copied');
                            }}
                            title={isAr ? 'نسخ الرقم القومي' : 'Copy National ID'}
                            className="text-muted-foreground hover:text-amber-400 p-0.5 rounded transition-colors cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <span dir="ltr" className="font-mono text-sm font-bold text-foreground tracking-wider select-all">
                        {selectedTicket.nationalId || selectedTicket.nationalIdMasked || (isAr ? 'غير متاح' : 'N/A')}
                      </span>
                    </div>

                    {/* Box 2: Contact Phone */}
                    <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-secondary/30 p-3 hover:border-teal-500/30 transition-colors">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1.5">
                          <Phone className="h-3.5 w-3.5 text-teal-400 shrink-0" />
                          {isAr ? 'رقم الهاتف' : 'Contact Phone'}
                        </span>
                        {selectedTicket.contactPhone && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(selectedTicket.contactPhone || '');
                              toast.success(isAr ? 'تم نسخ رقم الهاتف' : 'Phone copied');
                            }}
                            title={isAr ? 'نسخ رقم الهاتف' : 'Copy phone'}
                            className="text-muted-foreground hover:text-teal-400 p-0.5 rounded transition-colors cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      {selectedTicket.contactPhone ? (
                        <a
                          href={`tel:${selectedTicket.contactPhone}`}
                          dir="ltr"
                          className="font-mono text-sm font-bold text-teal-300 hover:underline truncate"
                        >
                          {selectedTicket.contactPhone}
                        </a>
                      ) : (
                        <span className="text-xs text-muted-foreground font-mono">{isAr ? 'غير متاح' : 'N/A'}</span>
                      )}
                    </div>

                    {/* Box 3: Target Department (Translated) */}
                    <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-secondary/30 p-3 hover:border-purple-500/30 transition-colors">
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <Building className="h-3.5 w-3.5 text-purple-400 shrink-0" />
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {isAr ? 'القسم المطلوب' : 'Target Dept'}
                        </span>
                      </div>
                      <span className="text-sm font-bold text-purple-300 truncate">
                        {formatDepartment(selectedTicket.department || selectedTicket.assignedGroup, locale) || (isAr ? 'عام' : 'General')}
                      </span>
                    </div>

                    {/* Box 4: Assigned Staff */}
                    <div className="flex flex-col justify-between rounded-xl border border-white/5 bg-secondary/30 p-3 hover:border-indigo-500/30 transition-colors">
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <User className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {isAr ? 'الموظف المسؤول' : 'Assigned Staff'}
                        </span>
                      </div>
                      <span className="text-sm font-bold text-foreground truncate flex items-center gap-1.5">
                        <span className={cn('h-2 w-2 rounded-full shrink-0', selectedTicket.assignedStaffName ? 'bg-emerald-400' : 'bg-muted-foreground/40')} />
                        <span className="truncate">{assigneeName(selectedTicket) || (isAr ? 'غير معين' : 'Unassigned')}</span>
                      </span>
                    </div>
                  </div>

                  {/* Optional Row: Contact Email */}
                  {selectedTicket.contactEmail && (
                    <div className="flex items-center justify-between rounded-lg border border-white/5 bg-secondary/20 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <Mail className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                        <span className="text-[11px] text-muted-foreground">{isAr ? 'البريد الإلكتروني' : 'Email'}:</span>
                        <a
                          href={`mailto:${selectedTicket.contactEmail}`}
                          dir="ltr"
                          className="font-mono text-sky-300 hover:underline truncate"
                        >
                          {selectedTicket.contactEmail}
                        </a>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(selectedTicket.contactEmail || '');
                          toast.success(isAr ? 'تم نسخ البريد الإلكتروني' : 'Email copied');
                        }}
                        className="text-muted-foreground hover:text-sky-300 text-[10px] flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Copy className="h-3 w-3" />
                        <span>{isAr ? 'نسخ' : 'Copy'}</span>
                      </button>
                    </div>
                  )}
                </Card>
              </div>

              <Card className="border-border bg-card/70 p-4">
                <p className="mb-2 text-xs font-semibold text-muted-foreground">{isAr ? 'تفاصيل البلاغ' : 'Ticket Details'}</p>
                <p className="whitespace-pre-wrap text-sm leading-7 text-foreground">{selectedTicket.description}</p>
              </Card>

              {selectedTicket.screenshotUrl && (
                <Card className="border-border bg-card/70 p-4">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-muted-foreground">
                      {isAr ? 'الصورة المرفقة' : 'Attached Screenshot'}
                    </p>
                    <span className="text-[11px] text-primary flex items-center gap-1 font-medium">
                      <ZoomIn className="h-3.5 w-3.5" />
                      {isAr ? 'انقر للتكبير والتصغير' : 'Click to zoom'}
                    </span>
                  </div>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setPreviewImageUrl(selectedTicket.screenshotUrl ?? null)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setPreviewImageUrl(selectedTicket.screenshotUrl ?? null);
                      }
                    }}
                    className="group relative cursor-pointer overflow-hidden rounded-xl border border-border/60 bg-black/20 p-2 transition-all hover:border-primary/50 hover:bg-black/30 focus:outline-none focus:ring-2 focus:ring-primary/50"
                  >
                    <Image
                      src={selectedTicket.screenshotUrl}
                      alt="Complaint Screenshot"
                      width={1200}
                      height={800}
                      unoptimized
                      className="h-auto max-h-80 w-full object-contain rounded-lg transition-transform duration-200 group-hover:scale-[1.01]"
                    />
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity duration-200 group-hover:opacity-100 backdrop-blur-[2px] rounded-xl">
                      <div className="flex items-center gap-2 rounded-squircle bg-black/80 px-3.5 py-1.5 text-xs font-bold text-white shadow-xl border border-white/15">
                        <ZoomIn className="h-4 w-4 text-teal-400" />
                        <span>{isAr ? 'عرض وتكبير الصورة' : 'Open & Zoom'}</span>
                      </div>
                    </div>
                  </div>
                </Card>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>{isAr ? 'الحالة' : 'Status'}</Label>
                  <Select value={selectedTicket.status} onValueChange={(value) => patchTicket(selectedTicket._id, { status: value })}>
                    <SelectTrigger className="cursor-pointer"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {statusWorkflow.map((item) => (
                        <SelectItem key={item} value={item} className="cursor-pointer">
                          {isAr ? statusLabels[item] : item.replace('_', ' ')}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{isAr ? 'الأولوية' : 'Priority'}</Label>
                  <Select value={selectedTicket.priority} onValueChange={(value) => patchTicket(selectedTicket._id, { priority: value })}>
                    <SelectTrigger className="cursor-pointer"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {(['low', 'medium', 'high', 'urgent'] as ComplaintPriority[]).map((item) => (
                        <SelectItem key={item} value={item} className="cursor-pointer">
                          {isAr ? priorityLabels[item] : item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{isAr ? 'القسم المسؤول' : 'Responsible Department'}</Label>
                  <Select value={selectedTicket.assignedGroup || 'none'} onValueChange={(value) => patchTicket(selectedTicket._id, { assignedGroup: value === 'none' ? '' : value })}>
                    <SelectTrigger className="cursor-pointer"><SelectValue /></SelectTrigger>
                    <SelectContent>
                       <SelectItem value="none" className="cursor-pointer">{isAr ? 'غير معين' : 'Unassigned'}</SelectItem>
                      {assignmentGroups.map((group) => <SelectItem key={group} value={group} className="cursor-pointer">{isAr ? group : (groupTranslations[group] || group)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{isAr ? 'مسؤول محدد' : 'Assigned Staff'}</Label>
                  <Select value={selectedTicket.assignedStaffId || 'none'} onValueChange={(value) => value !== 'none' && patchTicket(selectedTicket._id, { assignedStaffId: value })}>
                    <SelectTrigger className="cursor-pointer"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none" className="cursor-pointer">{isAr ? 'اختر موظف' : 'Select staff'}</SelectItem>
                      {assignees.map((staff) => <SelectItem key={staff._id} value={staff._id} className="cursor-pointer"><bdi>{formatStaffDisplayName(staff, locale)}</bdi> • {getStaffRoleLabel(staff.staffType, staff.role, locale, staff.titlePrefix)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Card className="border-border bg-card/70 p-4">
                <div className="mb-3 flex items-center gap-2">
                  <MessageSquareReply className="h-4 w-4 text-primary" />
                  <h3 className="font-bold text-foreground">{isAr ? 'المحادثة والردود' : 'Chat & Replies'}</h3>
                </div>
                <div className="max-h-64 space-y-3 overflow-y-auto rounded-xl border border-border/70 bg-background/40 p-3">
                  {selectedTicket.replies.length === 0 ? (
                    <p className="py-8 text-center text-xs text-muted-foreground">
                      {isAr ? 'لا توجد ردود بعد.' : 'No replies yet.'}
                    </p>
                  ) : (
                    selectedTicket.replies.map((reply, index) => {
                      const isStaffReply = reply.senderRole !== 'student';
                      return (
                        <div key={`${reply.createdAt}-${index}`} className={cn('max-w-[86%] rounded-2xl border p-3', isStaffReply ? 'me-auto border-primary/30 bg-primary/10' : 'ms-auto border-border bg-surface')}>
                          <p className="text-sm leading-6">{reply.message}</p>
                          <p className="mt-2 text-[11px] text-muted-foreground">
                            <bdi>{reply.senderRole === 'student' ? reply.senderName : staffName(reply.senderId, reply.senderName, reply.senderNameAr, reply.senderNameEn)}</bdi> • {reply.senderRole === 'student' ? (isAr ? 'طالب' : 'Student') : (isAr ? 'فريق الإدارة' : 'Admin Staff')} • {formatDate(reply.createdAt)}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>
                <form onSubmit={handleReply} className="mt-3 flex gap-2">
                  <Input value={replyMessage} onChange={(event) => setReplyMessage(event.target.value)} placeholder={isAr ? 'اكتب رداً للطالب...' : 'Write reply for student...'} />
                  <Button type="submit" disabled={drawerLoading || !replyMessage.trim()} className="gap-2 cursor-pointer disabled:cursor-not-allowed">
                    {isAr ? 'إرسال' : 'Send'}
                    {drawerLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </Button>
                </form>
              </Card>

              <Card className="border-border bg-card/70 p-4">
                <h3 className="font-bold text-foreground">{isAr ? 'ملاحظات داخلية' : 'Internal Notes'}</h3>
                <div className="mt-3 space-y-2">
                  {(selectedTicket.internalNotes ?? []).length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {isAr ? 'لا توجد ملاحظات داخلية.' : 'No internal notes yet.'}
                    </p>
                  ) : (
                    selectedTicket.internalNotes?.map((note, index) => (
                      <div key={`${note.createdAt}-${index}`} className="rounded-xl border border-border bg-surface/60 p-3">
                        <p className="text-sm">{note.message}</p>
                        <p className="mt-1 text-[11px] text-muted-foreground"><bdi>{staffName(note.authorId, note.authorName)}</bdi> • {formatDate(note.createdAt)}</p>
                      </div>
                    ))
                  )}
                  <Textarea value={internalNote} onChange={(event) => setInternalNote(event.target.value)} placeholder={isAr ? 'أضف ملاحظة لا تظهر للطالب...' : 'Add internal note (hidden from student)...'} rows={3} />
                  <Button type="button" variant="outline" disabled={!internalNote.trim() || drawerLoading} onClick={handleInternalNote} className="cursor-pointer disabled:cursor-not-allowed">
                    {isAr ? 'إضافة ملاحظة داخلية' : 'Add Internal Note'}
                  </Button>
                </div>
              </Card>

              <Card className="border-border bg-card/70 p-4">
                <h3 className="font-bold text-foreground">{isAr ? 'سجل الحالة' : 'Status History'}</h3>
                <div className="mt-3 space-y-2">
                  {(selectedTicket.statusHistory ?? []).map((item, index) => (
                    <div key={`${item.changedAt}-${index}`} className="flex items-center justify-between rounded-squircle border border-border bg-surface/60 p-3 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <span className="text-muted-foreground">{formatStatus(item.fromStatus, locale)}</span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-primary rtl:rotate-180" aria-hidden="true" />
                        <span className="text-foreground font-bold">{formatStatus(item.toStatus, locale)}</span>
                      </div>
                      <span className="text-muted-foreground">
                        {(item.changedByName === 'system' || !item.changedByName) ? (isAr ? 'النظام' : 'System') : <bdi>{staffName(item.changedBy, item.changedByName)}</bdi>} • {formatDate(item.changedAt, locale)}
                      </span>
                    </div>
                  ))}
                </div>
              </Card>

              <div className="flex flex-col gap-2 sm:flex-row no-print">
                <Button variant="destructive" onClick={() => patchTicket(selectedTicket._id, { status: 'closed' })} className="gap-2 cursor-pointer">
                  {isAr ? 'إغلاق التذكرة' : 'Close Ticket'}
                  <Lock className="h-4 w-4" />
                </Button>
                {canManageSettings && (
                  <ConfirmDialog
                    trigger={
                      <Button variant="destructive" className="gap-2 cursor-pointer bg-rose-600 hover:bg-rose-500">
                        {isAr ? 'حذف التذكرة' : 'Delete Ticket'}
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    }
                    title={isAr ? 'حذف التذكرة نهائياً' : 'Permanently Delete Ticket'}
                    description={
                      isAr
                        ? `هل أنت متأكد من حذف التذكرة #${selectedTicket.ticketNumber} نهائياً؟`
                        : `Are you sure you want to delete ticket #${selectedTicket.ticketNumber} permanently?`
                    }
                    confirmLabel={isAr ? 'حذف نهائي' : 'Delete'}
                    cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
                    onConfirm={() => handleDeleteTicket(selectedTicket._id)}
                  />
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Clear All Complaints Danger Modal */}
      <Dialog open={clearAllDialogOpen} onOpenChange={setClearAllDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl border border-border/70 bg-card">
          <DialogHeader className="text-start">
            <div className="flex items-center gap-2 text-rose-600">
              <Trash2 className="w-5 h-5" />
              <DialogTitle className="text-base font-bold">
                {isAr ? 'تأكيد مسح كافة الشكاوى والتذاكر' : 'Confirm Clear All Complaints'}
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-muted-foreground mt-1">
              {isAr
                ? 'سيتم حذف كافة الشكاوى وسجلات الردود الخاصة بجميع الطلاب نهائياً من قاعدة البيانات. هذا الإجراء لا يمكن التراجع عنه.'
                : 'All student complaints, attachments, and replies will be permanently deleted from the database. This action cannot be undone.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 space-y-1">
              <p className="font-bold flex items-center gap-1.5">
                <span>⚠️ {isAr ? 'تحذير أمني خطير' : 'Irreversible Action'}</span>
              </p>
              <p>
                {isAr
                  ? 'لتأكيد المسح الشامل لكافة الشكاوى، يرجى كتابة كلمة: "مسح"'
                  : 'To confirm purging all complaints, type "DELETE":'}
              </p>
            </div>

            <Input
              type="text"
              value={clearAllConfirmText}
              onChange={(e) => setClearAllConfirmText(e.target.value)}
              placeholder={isAr ? 'اكتب "مسح" للتأكيد' : 'Type "DELETE" to confirm'}
              className="text-xs h-9 text-center font-bold"
            />
          </div>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-start gap-2 pt-2 border-t border-border/70">
            <Button
              type="button"
              variant="outline"
              onClick={() => setClearAllDialogOpen(false)}
              className="text-xs h-9 cursor-pointer"
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button
              type="button"
              disabled={
                isDeleting ||
                (isAr
                  ? clearAllConfirmText.trim() !== 'مسح'
                  : clearAllConfirmText.trim().toUpperCase() !== 'DELETE')
              }
              onClick={handleClearAll}
              className="text-xs h-9 bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer shadow-xs"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{isAr ? 'جاري المسح...' : 'Clearing...'}</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isAr ? 'تأكيد المسح الشامل' : 'Confirm Purge'}</span>
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Lightbox for full-size screenshot preview with zoom and pan */}
      <ImageLightbox
        src={previewImageUrl}
        isOpen={Boolean(previewImageUrl)}
        onClose={() => setPreviewImageUrl(null)}
        title={selectedTicket ? `#${selectedTicket.ticketNumber} - ${selectedTicket.title}` : undefined}
      />
    </div>
  );
}

function RoutedComplaintsContent() {
  const ticket = useSearchParams().get('ticket');
  return <AdminComplaintsContent key={ticket ?? ''} />;
}

export default function ComplaintsPage() {
  return (
    <Suspense fallback={<PageSkeletonLoader />}>
      <PermissionGuard permission="complaints.read">
        <RoutedComplaintsContent />
      </PermissionGuard>
    </Suspense>
  );
}
