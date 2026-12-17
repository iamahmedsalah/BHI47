'use client';
import { TableCell } from '@/components/ui/table';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MoreVertical,
  Trash2,
  Eye,
  GraduationCap,
  ClipboardList,
  Bell,
  UsersRound,
} from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { toast } from 'sonner';
import api, { type PaginatedResponse, getApiErrorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  getLocalizedNotification,
  bulkDeleteAdminNotifications,
  type NotificationLog,
} from '@/lib/features/notifications';
import { DataTableShell, type ColumnDef } from '@/components/ui/data-table-shell';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogBody,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  useStudentNotificationHistory,
  HistoryFilters,
  HistoryPages,
  useHistoryTable,
} from './student-notification-history';
import { Pages, Channels, Delivery, base, dateText, panel } from './notification-controls';

const channels = (row: NotificationLog) =>
  row.channels || (row.meta?.deliveryChannel === 'in-app' ? ['portal'] : ['portal', 'push']);
type Reader = {
  userId: string;
  readAt: string;
  user?: { name: string; nameAr?: string; studentCode: string };
};
function Details({ row, close }: { row: NotificationLog; close: () => void }) {
  const ar = useLocale() === 'ar',
    [page, setPage] = useState(1);
  const { title, body } = getLocalizedNotification(row, ar);
  const readers = useQuery({
    queryKey: ['notice-readers', row._id, page],
    enabled: !!row.readCount,
    queryFn: async () =>
      (
        await api.get<PaginatedResponse<Reader>>(base + '/' + row._id + '/readers', {
          params: { page },
        })
      ).data,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent flush dir={ar ? 'rtl' : 'ltr'} className="notification-theme max-w-xl">
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>
            {row.sentBy?.name} · {dateText(row.createdAt, ar)}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <Channels channels={channels(row)} />
          <p className="whitespace-pre-wrap break-words text-sm">{body}</p>
          {row.audienceCount !== undefined && (
            <p className="text-sm">
              {ar ? 'المستلمون' : 'Recipients'} · {row.audienceCount}
            </p>
          )}
          {row.emailExcluded !== undefined && (
            <p className="text-sm">
              {ar ? 'المستبعدون من البريد' : 'Excluded from email'} · {row.emailExcluded}
            </p>
          )}
          {channels(row).includes('push') && (
            <div className="flex flex-wrap gap-3 text-sm">
              <Delivery status={row.deliveryStatus} />
              <span>
                {ar ? 'أجهزة ناجحة' : 'Successful devices'} · {row.pushSuccessCount || 0}
              </span>
              <span>
                {ar ? 'متعثرة' : 'Failed'} · {row.pushFailureCount || 0}
              </span>
            </div>
          )}
          <h3 className="border-t border-border pt-3 font-semibold">
            {ar ? 'قراءات البوابة' : 'Portal reads'} · {readers.data?.total ?? row.readCount ?? 0}
          </h3>
          {readers.isLoading ? (
            '…'
          ) : readers.isError ? (
            <Button onClick={() => void readers.refetch()}>
              {ar ? 'إعادة المحاولة' : 'Retry'}
            </Button>
          ) : (
            readers.data?.items.map((r) => (
              <div key={r.userId} className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  {ar ? r.user?.nameAr || r.user?.name : r.user?.name}{' '}
                  <bdi>{r.user?.studentCode}</bdi>
                </span>
                <time className="text-xs text-muted-foreground">{dateText(r.readAt, ar)}</time>
              </div>
            ))
          )}
          <Pages page={page} pages={readers.data?.totalPages} set={setPage} />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {ar ? 'إغلاق' : 'Close'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function StudentLog({ admin, recent = false }: { admin: boolean; recent?: boolean }) {
  const ar = useLocale() === 'ar',
    t = useTranslations('notifications'),
    client = useQueryClient();
  const [detail, setDetail] = useState<NotificationLog>(),
    [ids, setIds] = useState<string[]>([]);
  const table = useHistoryTable(),
    history = useStudentNotificationHistory(recent ? undefined : table),
    query = history.query;
  const remove = useMutation({
    mutationFn: bulkDeleteAdminNotifications,
    onSuccess: () => {
      setIds([]);
      table.setSelectedKeys([]);
      void client.invalidateQueries({ queryKey: queryKeys.notifications.adminList });
      void client.invalidateQueries({ queryKey: ['notice-stats'] });
      toast.success(ar ? 'تم الحذف' : 'Deleted');
    },
    onError: (e) => toast.error(getApiErrorMessage(e, ar ? 'تعذر الحذف' : 'Delete failed')),
  });
  const columns: ColumnDef<NotificationLog>[] = [
    {
      key: 'title',
      header: ar ? 'الإشعار' : 'Notification',
      render: (row) => {
        const { title, body } = getLocalizedNotification(row, ar);
        const Icon =
          row.meta?.type === 'quiz'
            ? ClipboardList
            : row.meta?.controlReleaseId
              ? GraduationCap
              : Bell;
        return (
          <button
            onClick={() => setDetail(row)}
            className="flex items-start gap-3 text-start min-w-0 max-w-md"
          >
            <span
              className={
                'shrink-0 rounded-squircle p-2 ' +
                (Icon === ClipboardList
                  ? 'bg-indigo-500/10 text-[var(--notice-email)]'
                  : 'bg-primary/10 text-primary')
              }
            >
              <Icon className="size-4" />
            </span>
            <span className="min-w-0 break-words">
              <strong className="line-clamp-2">{title}</strong>
              <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                {body}
              </span>
            </span>
          </button>
        );
      },
    },
    {
      key: 'audience',
      header: ar ? 'المستلمون' : 'Audience',
      render: (r) => (
        <span className="text-sm">
          {r.targetType === 'student' ? (
            <>
              {r.targetStudentId?.name} <bdi>{r.targetStudentId?.studentCode}</bdi>
            </>
          ) : r.targetType === 'course' ? (
            r.courseLabel
          ) : (
            t('target_' + r.targetType) + ' ' + (r.targetLevel || '')
          )}
          {r.audienceCount !== undefined && r.audienceCount > 1 && (
            <small className="block text-muted-foreground">{r.audienceCount}</small>
          )}
        </span>
      ),
    },
    {
      key: 'channels',
      header: ar ? 'القنوات' : 'Channels',
      render: (r) => (
        <div className="space-y-1">
          <Channels channels={channels(r)} />
          {channels(r).includes('push') && <Delivery status={r.deliveryStatus} />}
        </div>
      ),
    },
    {
      key: 'reads',
      header: ar ? 'القراءات' : 'Reads',
      render: (r) =>
        channels(r).includes('portal') ? (
          <button
            onClick={() => setDetail(r)}
            className="flex items-center gap-2 rounded-squircle border border-border px-3 py-2 hover:bg-secondary"
          >
            <UsersRound className="size-4 text-primary" />
            {r.readCount || 0}
          </button>
        ) : (
          '—'
        ),
    },
    {
      key: 'date',
      header: ar ? 'المرسل والتاريخ' : 'Sender & date',
      render: (r) => (
        <div className="space-y-1 text-xs">
          <bdi>{r.sentBy?.name}</bdi>
          <time className="block text-muted-foreground">{dateText(r.createdAt, ar)}</time>
        </div>
      ),
    },
    {
      key: 'actions',
      header: ar ? 'إجراءات' : 'Actions',
      render: (r) => (
        <Menu.Root dir={ar ? 'rtl' : 'ltr'}>
          <Menu.Trigger
            aria-label={ar ? 'إجراءات الإشعار' : 'Notification actions'}
            className="rounded-squircle p-3 hover:bg-secondary"
          >
            <MoreVertical className="size-4" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              align="end"
              className="notification-theme z-[160] min-w-40 rounded-xl border border-border bg-card p-1 text-sm text-foreground shadow-xl"
            >
              <Menu.Item
                className="flex items-center gap-2 rounded-lg p-3 outline-none focus:bg-secondary"
                onSelect={() => setDetail(r)}
              >
                <Eye className="size-4" />
                {ar ? 'تفاصيل وقراءات' : 'Details & reads'}
              </Menu.Item>
              {admin && (
                <Menu.Item
                  className="flex items-center gap-2 rounded-lg p-3 text-danger outline-none focus:bg-danger/10"
                  onSelect={() => setIds([r._id])}
                >
                  <Trash2 className="size-4" />
                  {ar ? 'حذف' : 'Delete'}
                </Menu.Item>
              )}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      ),
    },
  ];
  return (
    <div className="min-w-0 space-y-4">
      {!recent && (
        <div className={panel}>
          <HistoryFilters history={history} />
        </div>
      )}
      <DataTableShell
        columns={columns.map((column) => ({
          ...column,
          render: (row: NotificationLog, index: number) => (
            <TableCell className="text-start">{column.render(row, index)}</TableCell>
          ),
        }))}
        data={query.data?.items.slice(0, recent ? 5 : undefined) || []}
        keyExtractor={(r) => r._id}
        mobileCards={{
          identity: 'title',
          summary: ['title', 'audience', 'channels', 'reads', 'date', 'actions'],
        }}
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={query.refetch}
        emptyMessage={ar ? 'لا توجد إشعارات مطابقة' : 'No matching notifications'}
        enableSelection={admin && !recent}
        selectedKeys={table.selectedKeys}
        onSelectedKeysChange={table.setSelectedKeys}
        bulkActions={
          admin && !recent
            ? [
                {
                  label: ar ? 'حذف المحدد' : 'Delete selected',
                  variant: 'destructive',
                  icon: <Trash2 className="size-4" />,
                  onClick: setIds,
                },
              ]
            : undefined
        }
      />
      {!recent && <HistoryPages history={history} />}
      {detail && <Details row={detail} close={() => setDetail(undefined)} />}
      <ConfirmDialog
        dir={ar ? 'rtl' : 'ltr'}
        open={!!ids.length}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setIds([]);
        }}
        title={(ar ? 'حذف الإشعارات' : 'Delete notifications') + ' (' + ids.length + ')'}
        description={
          ar
            ? 'ستُحذف من صناديق الطلاب أيضًا. لا يمكن سحب البريد أو التنبيهات التي أُرسلت.'
            : 'This also removes notices from student inboxes. Sent emails and mobile alerts cannot be recalled.'
        }
        confirmLabel={ar ? 'حذف' : 'Delete'}
        cancelLabel={ar ? 'إلغاء' : 'Cancel'}
        destructive
        disabled={remove.isPending}
        onConfirm={() => remove.mutate(ids)}
      />
    </div>
  );
}
