'use client';

import { curriculumDepartmentLabel, PERMISSIONS } from "@student-portal/shared";

import Link from 'next/link';
import { AdminActionGroup } from '@/components/admin/action-group';
import React, { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  Wallet,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  CreditCard,
  Users,
  FileSpreadsheet,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { toast } from 'sonner';
import api, { getApiErrorMessage } from '@/lib/api';
import { downloadFileBlob, EXCEL_MIME_TYPE } from '@/lib/export-utils';
import { Button } from '@/components/ui/button';
import { DataTableShell, type ColumnDef } from '@/components/ui/data-table-shell';
import { TableCell } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { StatCard, StatCardRow } from '@/components/ui/stat-card';
import { FilterBar } from '@/components/ui/filter-bar';
import { useAuth } from '@/providers/auth-provider';

interface TuitionStudent {
  _id: string;
  studentCode: string;
  fullName: string;
  fullNameAr?: string;
  fullNameEn?: string;
  level: string;
  department?: string;
  isBlocked: boolean;
  tuitionFeesStatus: 'paid' | 'unpaid' | 'exempt';
  blockReason?: string;
  blockedAt?: string;
  unblockedAt?: string;
  createdAt: string;
  hasRecentChange?: boolean;
  recentChange?: {
    actionType: string;
    performedByName: string;
    changedAt: string;
  };
}

interface TuitionStats {
  total: number;
  blocked: number;
  paid: number;
  unpaid: number;
  exempt: number;
  changedInLast4Hours?: number;
}

interface StudentTuitionManagementProps {
  locale: string;
  canWrite: boolean;
  canImport: boolean;
}

export function StudentTuitionManagement({
  locale,
  canWrite,
  canImport,
}: StudentTuitionManagementProps) {
  const isAr = locale === 'ar';
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canViewSettlements =
    user?.role === 'admin' ||
    user?.permissions?.includes(PERMISSIONS.TUITION_SETTLEMENTS_READ);
  const settlementsPath = user?.role === 'admin' || user?.permissions?.includes(PERMISSIONS.ADMISSIONS_ACCESS)
    ? 'admissions?tab=settlement'
    : 'tuition/settlements';

  const searchParams = useSearchParams();

  // Filters State (persisted across refreshes)
  const [page, setPage] = useState(() => Number(searchParams?.get('tuitionPage')) || 1);
  const [search, setSearch] = useState(() => searchParams?.get('tuitionSearch') || '');
  const [selectedLevel, setSelectedLevel] = useState<string>(() => searchParams?.get('tuitionLevel') || 'all');
  const [selectedBlockStatus, setSelectedBlockStatus] = useState<string>(() => searchParams?.get('tuitionBlock') || 'all');
  const [selectedTuitionStatus, setSelectedTuitionStatus] = useState<string>(() => searchParams?.get('tuitionStatus') || 'all');
  const [filterRecentChanges, setFilterRecentChanges] = useState<boolean>(() => searchParams?.get('tuitionRecent') === 'true');

  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.get('tab') === 'tuition') {
          if (page > 1) url.searchParams.set('tuitionPage', String(page));
          else url.searchParams.delete('tuitionPage');

          if (search) url.searchParams.set('tuitionSearch', search);
          else url.searchParams.delete('tuitionSearch');

          if (selectedLevel !== 'all') url.searchParams.set('tuitionLevel', selectedLevel);
          else url.searchParams.delete('tuitionLevel');

          if (selectedBlockStatus !== 'all') url.searchParams.set('tuitionBlock', selectedBlockStatus);
          else url.searchParams.delete('tuitionBlock');

          if (selectedTuitionStatus !== 'all') url.searchParams.set('tuitionStatus', selectedTuitionStatus);
          else url.searchParams.delete('tuitionStatus');

          if (filterRecentChanges) url.searchParams.set('tuitionRecent', 'true');
          else url.searchParams.delete('tuitionRecent');

          window.history.replaceState(null, '', url.toString());
        }
      } catch {}
    }
  }, [page, search, selectedLevel, selectedBlockStatus, selectedTuitionStatus, filterRecentChanges]);

  // Selection for bulk actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Dialog States
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [sheetValidated, setSheetValidated] = useState(false);
  const [sheetApplied, setSheetApplied] = useState(false);
  const [uploadResult, setUploadResult] = useState<{
    totalRows: number;
    updatedCount: number;
    errorCount: number;
    errors: string[];
  } | null>(null);

  // Bulk confirmation dialogs
  const [isBulkBlockOpen, setIsBulkBlockOpen] = useState(false);
  const [isBulkUnblockOpen, setIsBulkUnblockOpen] = useState(false);

  // 1. Fetch Summary Statistics
  const { data: stats, isLoading: isStatsLoading, refetch: refetchStats } = useQuery<TuitionStats>({
    queryKey: ['admin-tuition-stats'],
    queryFn: async () => {
      const res = await api.get<TuitionStats>('/admin/students/tuition/stats');
      return res.data;
    },
  });

  // 2. Fetch Students Tuition List
  const {
    data: listData,
    isLoading: isListLoading,
    isError: isListError,
    error: listError,
    isFetching,
    refetch: refetchList,
  } = useQuery<{
    items: TuitionStudent[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }>({
    queryKey: [
      'admin-tuition-list',
      page,
      search,
      selectedLevel,
      selectedBlockStatus,
      selectedTuitionStatus,
      filterRecentChanges,
    ],
    queryFn: async () => {
      const params: Record<string, string | number> = {
        page,
        limit: 20,
      };
      if (search.trim()) params.search = search.trim();
      if (selectedLevel !== 'all') params.level = selectedLevel;
      if (selectedBlockStatus !== 'all') params.isBlocked = selectedBlockStatus;
      if (selectedTuitionStatus !== 'all') params.tuitionFeesStatus = selectedTuitionStatus;
      if (filterRecentChanges) params.changedInLastHours = 'true';

      const res = await api.get('/admin/students/tuition/list', { params });
      return res.data;
    },
  });

  const students = listData?.items || [];
  const totalStudents = listData?.total || 0;
  const totalPages = listData?.totalPages || 1;

  // Single Toggle Mutation
  const toggleStatusMutation = useMutation({
    mutationFn: async ({
      studentId,
      isBlocked,
      tuitionFeesStatus,
    }: {
      studentId: string;
      isBlocked: boolean;
      tuitionFeesStatus?: 'paid' | 'unpaid';
    }) => {
      const res = await api.patch(`/admin/students/tuition/${studentId}/status`, {
        isBlocked,
        tuitionFeesStatus,
        blockReason: isBlocked ? 'عدم سداد المصروفات الدراسية' : undefined,
      });
      return res.data;
    },
    onSuccess: (data) => {
      toast.success(data.message || (isAr ? 'تم تحديث حالة الطالب بنجاح' : 'Status updated successfully'));
      void queryClient.invalidateQueries({ queryKey: ['admin-tuition-list'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-tuition-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
    },
    onError: (err) => {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل تحديث حالة الطالب' : 'Failed to update status'));
    },
  });

  // Bulk Toggle Mutation
  const bulkToggleMutation = useMutation({
    mutationFn: async ({
      studentIds,
      isBlocked,
    }: {
      studentIds: string[];
      isBlocked: boolean;
    }) => {
      const res = await api.post('/admin/students/tuition/bulk-toggle', {
        studentIds,
        isBlocked,
        tuitionFeesStatus: isBlocked ? 'unpaid' : 'paid',
        blockReason: isBlocked ? 'عدم سداد المصروفات الدراسية' : undefined,
      });
      return res.data;
    },
    onSuccess: (data) => {
      toast.success(data.message || (isAr ? 'تم تحديث الطلاب المحددين بنجاح' : 'Bulk update successful'));
      setSelectedIds([]);
      setIsBulkBlockOpen(false);
      setIsBulkUnblockOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['admin-tuition-list'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-tuition-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
    },
    onError: (err) => {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل التحديث الجماعي' : 'Bulk update failed'));
    },
  });

  // Download Template
  const handleDownloadTemplate = async () => {
    try {
      setIsDownloadingTemplate(true);
      const res = await api.get('/admin/students/tuition/status-import/template', {
        responseType: 'blob',
      });
      await downloadFileBlob(res, 'tuition-status-template.xlsx', EXCEL_MIME_TYPE);
      toast.success(isAr ? 'تم تحميل نموذج كشف المصروفات بنجاح' : 'Tuition template downloaded');
    } catch (err) {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل تحميل النموذج' : 'Failed to download template'));
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  // Export Filtered Tuition to Excel
  const handleExportTuition = async () => {
    try {
      setIsExporting(true);
      const params: Record<string, string> = {};
      if (search.trim()) params.search = search.trim();
      if (selectedLevel !== 'all') params.level = selectedLevel;
      if (selectedBlockStatus !== 'all') params.isBlocked = selectedBlockStatus;
      if (selectedTuitionStatus !== 'all') params.tuitionFeesStatus = selectedTuitionStatus;
      if (filterRecentChanges) params.changedInLastHours = 'true';

      const res = await api.get('/admin/students/tuition/export', {
        params,
        responseType: 'blob',
      });
      const timestamp = new Date().toISOString().slice(0, 10);
      await downloadFileBlob(
        res,
        `tuition-and-block-report-${timestamp}.xlsx`,
        EXCEL_MIME_TYPE,
      );
      toast.success(
        isAr
          ? 'تم تصدير كشف المصروفات والحجب بنجاح'
          : 'Tuition and block report exported successfully',
      );
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          isAr ? 'فشل تصدير كشف المصروفات' : 'Failed to export tuition report',
        ),
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleUploadExcel = async () => {
    if (!uploadFile || !canImport || sheetApplied) return;
    const formData = new FormData();
    formData.append('file', uploadFile);
    const apply = sheetValidated;
    setIsUploading(true);
    try {
      const endpoint = apply ? '/admin/students/tuition/status-import' : '/admin/students/tuition/status-import/preview';
      const { data } = await api.post<NonNullable<typeof uploadResult>>(endpoint, formData);
      setUploadResult(data);
      setSheetValidated(data.errorCount === 0);
      if (apply && !data.errorCount) {
        setSheetApplied(true);
        toast.success(isAr ? 'تم تطبيق تحديثات الشيت' : 'Spreadsheet updates applied');
        void queryClient.invalidateQueries({ queryKey: ['admin-tuition-list'] });
        void queryClient.invalidateQueries({ queryKey: ['admin-tuition-stats'] });
        void queryClient.invalidateQueries({ queryKey: ['students'] });
      }
    } catch (err) {
      toast.error(getApiErrorMessage(err, isAr ? 'فشل استيراد الملف' : 'Failed to import file'));
    } finally {
      setIsUploading(false);
    }
  };

  // Selection helpers
  const columns: ColumnDef<TuitionStudent>[] = [
    {
      key: 'code',
      header: isAr ? 'كود الطالب' : 'Student code',
      render: (student) => (
        <TableCell><bdi className="font-mono text-sm font-medium">{student.studentCode}</bdi></TableCell>
      ),
    },
    {
      key: 'name',
      header: isAr ? 'اسم الطالب' : 'Student name',
      render: (student) => (
        <TableCell className="font-semibold">
          <bdi>{isAr ? student.fullNameAr || student.fullName : student.fullName}</bdi>
          {student.fullNameAr && !isAr && <bdi className="block text-xs text-muted-foreground">{student.fullNameAr}</bdi>}
        </TableCell>
      ),
    },
    {
      key: 'academic',
      header: isAr ? 'المستوى / القسم' : 'Level / Department',
      render: (student) => (
        <TableCell>
          <span>{isAr ? `المستوى ${student.level || 1}` : `Level ${student.level || 1}`}</span>
          {student.department && <span className="block text-xs text-muted-foreground">{curriculumDepartmentLabel(student.department, locale)}</span>}
        </TableCell>
      ),
    },
    {
      key: 'tuition',
      header: isAr ? 'المصروفات' : 'Tuition',
      render: (student) => {
        const tuition = {
          paid: { label: isAr ? 'مسدد' : 'Paid', tone: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' },
          exempt: { label: isAr ? 'معفى' : 'Exempt', tone: 'bg-sky-500/10 text-sky-700 dark:text-sky-400' },
          unpaid: { label: isAr ? 'غير مسدد' : 'Unpaid', tone: 'bg-rose-500/10 text-rose-700 dark:text-rose-400' },
        };
        const status = tuition[student.tuitionFeesStatus] ?? tuition.unpaid;
        return (
          <TableCell>
            <span className={cn('inline-flex rounded-squircle px-2 py-1 text-xs font-semibold', status.tone)}>{status.label}</span>
          </TableCell>
        );
      },
    },
    {
      key: 'block',
      header: isAr ? 'حالة الحساب' : 'Account status',
      render: (student) => (
        <TableCell>
          <span className={cn(
            'inline-flex items-center gap-1 rounded-squircle px-2 py-1 text-xs font-semibold',
            student.isBlocked ? 'bg-rose-500/10 text-rose-700 dark:text-rose-400' : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
          )}>
            {student.isBlocked ? <ShieldAlert aria-hidden="true" className="size-4 shrink-0" /> : <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />}
            {student.isBlocked ? (isAr ? 'محجوب' : 'Blocked') : (isAr ? 'مفعّل' : 'Active')}
          </span>
        </TableCell>
      ),
    },
    {
      key: 'reason',
      header: isAr ? 'السبب وتاريخ التحديث' : 'Reason / Updated',
      render: (student) => (
        <TableCell>
          {student.isBlocked ? student.blockReason || (isAr ? 'عدم سداد المصروفات' : 'Unpaid tuition') : '—'}
          {student.hasRecentChange && student.recentChange && (
            <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground" title={student.recentChange.changedAt}>
              <Clock aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{isAr ? `تعديل حديث: ${student.recentChange.performedByName || 'مشرف'}` : `Updated: ${student.recentChange.performedByName || 'Staff'}`}</span>
            </div>
          )}
        </TableCell>
      ),
    },
  ];

  if (canWrite) columns.push({
    key: 'actions',
    header: isAr ? 'الإجراءات' : 'Actions',
    render: (student) => (
      <TableCell>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={toggleStatusMutation.isPending}
          onClick={() => toggleStatusMutation.mutate({
            studentId: student._id,
            isBlocked: !student.isBlocked,
            tuitionFeesStatus: student.isBlocked ? 'paid' : 'unpaid',
          })}
          className={cn(
            'h-11 gap-1.5 text-xs font-bold md:h-7 [&_svg]:size-3.5',
            student.isBlocked
              ? 'border-emerald-500/40 text-emerald-700 hover:bg-emerald-500/10 hover:text-emerald-700 dark:text-emerald-400'
              : 'border-rose-500/40 text-rose-700 hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400',
          )}
        >
          {student.isBlocked ? <ShieldCheck aria-hidden="true" /> : <ShieldAlert aria-hidden="true" />}
          {student.isBlocked ? (isAr ? 'إلغاء الحجب' : 'Unblock') : (isAr ? 'حجب' : 'Block')}
        </Button>
      </TableCell>
    ),
  });

  return (
    <div className="space-y-6">
      {/* 1. Summary Statistics Cards */}
      <StatCardRow>
        <StatCard
          title={isAr ? 'إجمالي الطلاب المقيدين' : 'Total Students'}
          value={isStatsLoading ? '...' : (stats?.total ?? 0).toLocaleString()}
          icon={<Users className="h-5 w-5" />}
          color="#0D9488"
          subtitle={isAr ? 'المسجلين بالمنظومة' : 'Active Registry'}
        />
        <StatCard
          title={isAr ? 'مسددي المصروفات (مفعل)' : 'Paid Tuition (Active)'}
          value={isStatsLoading ? '...' : (stats?.paid ?? 0).toLocaleString()}
          icon={<ShieldCheck className="h-5 w-5" />}
          color="#10B981"
          subtitle={isAr ? 'مسموح لهم بالخدمات والكويزات' : 'Full system & quiz access'}
        />
        <StatCard
          title={isAr ? 'غير مسددين (محجوب)' : 'Unpaid (Blocked)'}
          value={isStatsLoading ? '...' : (stats?.blocked ?? 0).toLocaleString()}
          icon={<ShieldAlert className="h-5 w-5" />}
          color="#F43F5E"
          subtitle={isAr ? 'محجوب عنهم الكويزات والمنهج' : 'Syllabus & quizzes withheld'}
        />
        <StatCard
          title={isAr ? 'حالات الإعفاء' : 'Fee Exemptions'}
          value={isStatsLoading ? '...' : (stats?.exempt ?? 0).toLocaleString()}
          icon={<CreditCard className="h-5 w-5" />}
          color="#0EA5E9"
          subtitle={isAr ? 'معفيون بقرار إداري' : 'Special grant / exempt'}
        />
        <StatCard
          title={isAr ? 'تعديلات آخر 4 ساعات' : 'Recent 4h Changes'}
          value={isStatsLoading ? '...' : (stats?.changedInLast4Hours ?? 0).toLocaleString()}
          icon={<Clock className="h-5 w-5" />}
          color="#F59E0B"
          subtitle={isAr ? 'تحديثات الحجب وسداد المصروفات' : 'Tuition & block updates'}
        />
      </StatCardRow>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {canViewSettlements && (
          <Button asChild size="sm" variant="link" className="text-sm max-md:size-11 max-md:shrink-0 max-md:gap-0 max-md:p-0">
            <Link href={`/${locale}/admin/${settlementsPath}`}>
              <Wallet aria-hidden="true" />
              <span className="max-md:sr-only">{isAr ? 'التسويات المالية' : 'Financial settlements'}</span>
            </Link>
          </Button>
        )}
        <AdminActionGroup rtl={isAr} actions={[
          {
            id: 'export',
            label: isAr ? 'تصدير الكشف (.xlsx)' : 'Export List (.xlsx)',
            icon: isExporting ? <Loader2 className="animate-spin" /> : <Download className="text-primary" />,
            className: 'text-xs font-semibold',
            disabled: isExporting,
            onSelect: handleExportTuition,
          },
          canImport && {
            id: 'template',
            label: isAr ? 'تحميل شيت النموذج (.xlsx)' : 'Download Template',
            icon: isDownloadingTemplate ? <Loader2 className="animate-spin" /> : <Download className="text-teal-500" />,
            className: 'text-xs font-semibold',
            disabled: isDownloadingTemplate,
            onSelect: handleDownloadTemplate,
          },
          canImport && {
            id: 'import',
            label: isAr ? 'استيراد كشف المصروفات والحجب' : 'Upload Tuition Sheet',
            icon: <Upload />,
            shortcut: true,
            variant: 'default',
            className: 'text-xs font-semibold text-white shadow-sm hover:bg-primary-hover',
            onSelect: () => {
              setUploadFile(null);
              setUploadResult(null);
              setSheetValidated(false);
              setSheetApplied(false);
              setIsUploadOpen(true);
            },
          },
        ]} />
      </div>

      {/* 3. FilterBar matching Students Directory */}
      <FilterBar
        search={search}
        onSearchChange={(val) => {
          setSearch(val);
          setPage(1);
        }}
        searchPlaceholder={isAr ? 'بحث بالكود أو الاسم...' : 'Search by code or name...'}
      >
        {/* Level Filter */}
        <Select
          value={selectedLevel}
          onValueChange={(val) => {
            setSelectedLevel(val);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-full border-border bg-secondary/50 lg:w-[150px] text-xs h-10 rounded-squircle">
            <SelectValue placeholder={isAr ? 'المستوى' : 'Level'} />
          </SelectTrigger>
          <SelectContent className="border-border bg-card text-xs" dir={isAr ? 'rtl' : 'ltr'}>
            <SelectItem value="all">{isAr ? 'جميع المستويات' : 'All Levels'}</SelectItem>
            <SelectItem value="1">{isAr ? 'المستوى الأول' : 'Level 1'}</SelectItem>
            <SelectItem value="2">{isAr ? 'المستوى الثاني' : 'Level 2'}</SelectItem>
            <SelectItem value="3">{isAr ? 'المستوى الثالث' : 'Level 3'}</SelectItem>
            <SelectItem value="4">{isAr ? 'المستوى الرابع' : 'Level 4'}</SelectItem>
          </SelectContent>
        </Select>

        {/* Block Status Filter */}
        <Select
          value={selectedBlockStatus}
          onValueChange={(val) => {
            setSelectedBlockStatus(val);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-full border-border bg-secondary/50 lg:w-[160px] text-xs h-10 rounded-squircle">
            <SelectValue placeholder={isAr ? 'حالة الحجب' : 'Block Status'} />
          </SelectTrigger>
          <SelectContent className="border-border bg-card text-xs" dir={isAr ? 'rtl' : 'ltr'}>
            <SelectItem value="all">{isAr ? 'الحجب: الكل' : 'All Block Status'}</SelectItem>
            <SelectItem value="false">{isAr ? 'مفعل (نشط)' : 'Active (Unblocked)'}</SelectItem>
            <SelectItem value="true">{isAr ? 'محجوب (غير مسدد)' : 'Blocked (Unpaid)'}</SelectItem>
          </SelectContent>
        </Select>

        {/* Tuition Status Filter */}
        <Select
          value={selectedTuitionStatus}
          onValueChange={(val) => {
            setSelectedTuitionStatus(val);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-full border-border bg-secondary/50 lg:w-[160px] text-xs h-10 rounded-squircle">
            <SelectValue placeholder={isAr ? 'حالة المصروفات' : 'Tuition Status'} />
          </SelectTrigger>
          <SelectContent className="border-border bg-card text-xs" dir={isAr ? 'rtl' : 'ltr'}>
            <SelectItem value="all">{isAr ? 'المصروفات: الكل' : 'All Tuition'}</SelectItem>
            <SelectItem value="paid">{isAr ? 'مسدد بالكامل' : 'Paid'}</SelectItem>
            <SelectItem value="unpaid">{isAr ? 'غير مسدد' : 'Unpaid'}</SelectItem>
            <SelectItem value="exempt">{isAr ? 'معفى من الرسوم' : 'Exempt'}</SelectItem>
          </SelectContent>
        </Select>

        {/* 4h Changes Quick Filter Toggle */}
        <Button
          type="button"
          variant={filterRecentChanges ? 'default' : 'outline'}
          size="sm"
          onClick={() => {
            setFilterRecentChanges((prev) => !prev);
            setPage(1);
          }}
          className={cn(
            'h-10 px-3 text-xs font-semibold gap-1.5 shrink-0',
            filterRecentChanges && 'bg-amber-600 hover:bg-amber-700 text-white border-amber-600 shadow-sm',
          )}
          title={isAr ? 'تصفية الطلاب الذين طرأت عليهم تعديلات خلال آخر 4 ساعات' : 'Filter students modified in last 4 hours'}
        >
          <Clock className="h-3.5 w-3.5" />
          <span>{isAr ? 'تعديلات 4س' : '4h Changes'}</span>
          {typeof stats?.changedInLast4Hours === 'number' && stats.changedInLast4Hours > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                filterRecentChanges
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
              }`}
            >
              {stats.changedInLast4Hours}
            </span>
          )}
        </Button>

        {/* Refresh Button */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void refetchList();
            void refetchStats();
          }}
          disabled={isFetching}
          className="h-10 w-10 p-0 shrink-0"
          title={isAr ? 'تحديث البيانات' : 'Refresh'}
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
        </Button>
      </FilterBar>

      {/* 3. Bulk Action Bar (Visible when rows selected) */}
      {selectedIds.length > 0 && canWrite && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs animate-in fade-in">
          <div className="flex items-center gap-2">
            <span className="font-bold text-primary">
              {isAr
                ? `تم تحديد ${selectedIds.length} طالب`
                : `${selectedIds.length} students selected`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => setIsBulkBlockOpen(true)}
              disabled={bulkToggleMutation.isPending}
              className="h-7 rounded-squircle bg-rose-600 text-[11px] font-bold text-white hover:bg-rose-700 gap-1"
            >
              <ShieldAlert className="h-3 w-3" />
              <span>{isAr ? 'حجب المحددين' : 'Block Selected'}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              onClick={() => setIsBulkUnblockOpen(true)}
              disabled={bulkToggleMutation.isPending}
              className="h-7 rounded-squircle bg-emerald-600 text-[11px] font-bold text-white hover:bg-emerald-700 gap-1"
            >
              <ShieldCheck className="h-3 w-3" />
              <span>{isAr ? 'إلغاء حجب المحددين' : 'Unblock Selected'}</span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSelectedIds([])}
              className="h-7 rounded-squircle text-[11px] text-muted-foreground hover:bg-secondary/60"
            >
              {isAr ? 'إلغاء التحديد' : 'Clear'}
            </Button>
          </div>
        </div>
      )}

      <div className="min-w-0 overflow-hidden rounded-2xl border border-border/80 bg-card/60">
        <DataTableShell
          className="rounded-none border-0 shadow-none"
          columns={columns}
          data={students}
          keyExtractor={(student) => student._id}
          mobileCards={{ identity: 'name', summary: ['name', 'code', 'tuition', 'block'] }}
          enableSelection={canWrite}
          selectedKeys={selectedIds}
          onSelectedKeysChange={setSelectedIds}
          selectionLabels={{
            all: isAr ? 'تحديد كل الطلبة' : 'Select all students',
            row: (student) => isAr ? `تحديد الطالب ${student.studentCode}` : `Select student ${student.studentCode}`,
            details: (student) => isAr ? `تفاصيل المصروفات ${student.studentCode}` : `Tuition details for ${student.studentCode}`,
          }}
          isLoading={isListLoading}
          isError={isListError}
          error={listError}
          loadingMessage={isAr ? 'جاري تحميل سجلات المصروفات…' : 'Loading tuition records…'}
          emptyMessage={isAr ? 'لا توجد سجلات مطابقة للبحث' : 'No matching tuition records found'}
          errorMessage={isAr ? 'تعذّر تحميل سجلات المصروفات' : 'Unable to load tuition records'}
          retryLabel={isAr ? 'إعادة المحاولة' : 'Retry'}
          onRetry={() => void refetchList()}
        />

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 px-3 py-3 text-sm">
            <span className="text-muted-foreground">
              {isAr
                ? `صفحة ${page} من ${totalPages} (إجمالي ${totalStudents} طالب)`
                : `Page ${page} of ${totalPages} (${totalStudents} students)`}
            </span>

            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="h-7 rounded-squircle text-xs"
              >
                {isAr ? 'السابق' : 'Previous'}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="h-7 rounded-squircle text-xs"
              >
                {isAr ? 'التالي' : 'Next'}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 5. Upload Excel Dialog with Batching Progress */}
      <Dialog open={isUploadOpen} onOpenChange={setIsUploadOpen}>
        <DialogContent
          className="glass max-h-[90vh] max-w-xl overflow-y-auto rounded-2xl border border-white/10 p-6 text-start"
          dir={isAr ? 'rtl' : 'ltr'}
        >
          <DialogHeader className="border-b border-border/70 pb-3 text-start">
            <DialogTitle className="flex items-center gap-2 text-base font-bold text-foreground">
              <Upload className="h-5 w-5 text-primary" />
              <span>{isAr ? 'استيراد وتحديث كشف المصروفات والحجب' : 'Upload Tuition & Block Status'}</span>
            </DialogTitle>
            <p className="text-xs text-muted-foreground mt-1">
              {isAr
                ? 'تحديث حالة سداد المصروفات وحجب الطلاب دفعة واحدة عبر ملف Excel مع التحقق الآمن'
                : 'Batch-update tuition fees and account block status via Excel sheet'}
            </p>
          </DialogHeader>

          <div className="space-y-4 pt-3">
            {/* Template Info Card */}
            <div className="flex items-center justify-between rounded-xl border border-teal-500/25 bg-teal-500/5 p-3 text-xs">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <span className="text-muted-foreground">
                  {isAr
                    ? 'الأعمدة: كود الطالب | حالة المصروفات | سبب الحجب (اختياري)'
                    : 'Columns: Student Code | Payment Status | Block Reason (optional)'}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleDownloadTemplate()}
                disabled={isDownloadingTemplate}
                className="h-7 text-[11px] font-semibold text-teal-700 hover:bg-teal-500/10 dark:text-teal-300 gap-1 rounded-squircle"
              >
                <Download className="h-3 w-3" />
                <span>{isAr ? 'النموذج' : 'Template'}</span>
              </Button>
            </div>

            {/* File Drag & Drop */}
            <div className="relative flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-border/80 bg-surface/40 p-5 text-center transition-all hover:border-primary/50 hover:bg-primary/5">
              <input
                type="file"
                accept=".xlsx"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    setUploadFile(f);
                    setUploadResult(null);
                    setSheetValidated(false);
                setSheetApplied(false);
                  }
                }}
                disabled={isUploading}
                className="absolute inset-0 h-full w-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
              />
              <FileSpreadsheet className="h-8 w-8 text-primary/70 mb-2" />
              {uploadFile ? (
                <div className="flex items-center gap-2 rounded-squircle bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
                  <span>{uploadFile.name}</span>
                  <span className="text-[10px] text-muted-foreground">
                    ({(uploadFile.size / 1024).toFixed(1)} KB)
                  </span>
                </div>
              ) : (
                <div>
                  <p className="text-xs font-semibold text-foreground">
                    {isAr ? 'اضغط لاختيار ملف Excel أو اسحبه هنا' : 'Click or drag Excel file here'}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {isAr ? 'يدعم ملفات (.xlsx) حتى 10 ميجابايت' : 'Supports .xlsx up to 10MB'}
                  </p>
                </div>
              )}
            </div>

            {/* Results Feedback */}
            {uploadResult && (
              <div
                className={`rounded-xl border p-3.5 text-xs space-y-2 animate-in fade-in ${
                  uploadResult.errorCount > 0 && uploadResult.updatedCount === 0
                    ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                <div className="flex items-center gap-2 font-bold">
                  {uploadResult.errorCount === 0 ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-rose-400" />
                  )}
                  <span>
                    {sheetApplied
                      ? (isAr ? `تم تحديث ${uploadResult.updatedCount} طالب` : `${uploadResult.updatedCount} students updated`)
                      : sheetValidated
                        ? (isAr ? `${uploadResult.totalRows} صف جاهز للتطبيق` : `${uploadResult.totalRows} rows ready to apply`)
                        : (isAr ? 'صحّح الصفوف التالية ثم ارفع الملف من جديد' : 'Correct these rows and upload the file again')}
                  </span>
                </div>

                {uploadResult.errors.length > 0 && (
                  <div className="mt-2 space-y-1 text-[11px] text-rose-300 border-t border-rose-500/20 pt-2">
                    <p className="font-bold">
                      {isAr ? 'أخطاء وتنبيهات في بعض السطور:' : 'Row warnings/errors:'}
                    </p>
                    <ul className="list-disc list-inside space-y-0.5 max-h-32 overflow-y-auto">
                      {uploadResult.errors.map((err, idx) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="mt-4 gap-2 border-t border-border/80 pt-4 rtl:sm:justify-start">
            <Button
              type="button"
              disabled={!uploadFile || isUploading || sheetApplied || Boolean(uploadResult && uploadResult.errorCount > 0)}
              onClick={handleUploadExcel}
              className="rounded-squircle bg-primary text-xs font-semibold text-white hover:bg-primary-hover gap-1.5 cursor-pointer"
            >
              {isUploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>{sheetValidated ? (isAr ? 'تأكيد التحديث' : 'Apply updates') : (isAr ? 'مراجعة الشيت' : 'Validate workbook')}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setIsUploadOpen(false)}
              className="rounded-squircle text-xs cursor-pointer"
            >
              {isAr ? 'إغلاق' : 'Close'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Block Confirmation */}
      <ConfirmDialog
        open={isBulkBlockOpen}
        onOpenChange={setIsBulkBlockOpen}
        title={isAr ? 'تأكيد حجب الطلاب المحددين' : 'Confirm Bulk Block'}
        description={
          isAr
            ? `هل أنت متأكد من حجب ${selectedIds.length} طالب لعدم سداد المصروفات الدراسية؟ سيتم منعهم من الوصول للكويزات وتحميل المناهج حتى تسوية المصروفات.`
            : `Are you sure you want to block ${selectedIds.length} selected students? They will be restricted from quizzes and syllabus access until tuition is settled.`
        }
        confirmLabel={isAr ? 'حجب الحسابات' : 'Block Accounts'}
        cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
        onConfirm={() =>
          bulkToggleMutation.mutate({
            studentIds: selectedIds,
            isBlocked: true,
          })
        }
        destructive
      />

      {/* Bulk Unblock Confirmation */}
      <ConfirmDialog
        open={isBulkUnblockOpen}
        onOpenChange={setIsBulkUnblockOpen}
        title={isAr ? 'تأكيد إلغاء حجب وتفعيل الطلاب' : 'Confirm Bulk Unblock'}
        description={
          isAr
            ? `هل أنت متأكد من إلغاء حجب وتفعيل ${selectedIds.length} طالب؟ سيتم تمكين وصولهم لكافة الخدمات والكويزات.`
            : `Are you sure you want to unblock ${selectedIds.length} selected students? All portal services will be restored.`
        }
        confirmLabel={isAr ? 'إلغاء الحجب والتفعيل' : 'Unblock & Activate'}
        cancelLabel={isAr ? 'إلغاء' : 'Cancel'}
        onConfirm={() =>
          bulkToggleMutation.mutate({
            studentIds: selectedIds,
            isBlocked: false,
          })
        }
      />
    </div>
  );
}
