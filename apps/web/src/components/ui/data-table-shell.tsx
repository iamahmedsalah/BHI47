'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { AlertCircle, ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, Inbox, Loader2 } from 'lucide-react';
import { getApiErrorDetails } from '@/lib/api';
import { cn } from '@/lib/cn';
import { GlassCard } from '@/components/ui/glass-card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface LoadingPlaceholderProps {
  message?: string;
}

export function TableLoading({ message }: LoadingPlaceholderProps) {
  return (
    <div className="flex min-h-60 flex-col items-center justify-center gap-3 p-8 text-center">
      <Loader2 className="h-6 w-6 animate-spin text-primary" />
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}

interface EmptyPlaceholderProps {
  message?: string;
  icon?: React.ReactNode;
}

export function TableEmpty({ message, icon }: EmptyPlaceholderProps) {
  return (
    <div className="flex min-h-60 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground">
      <div className="flex h-12 w-12 items-center justify-center rounded-squircle border border-border bg-surface/50 text-muted-foreground">
        {icon ?? <Inbox className="h-5 w-5" />}
      </div>
      <p className="max-w-sm text-sm">{message ?? 'No data found.'}</p>
    </div>
  );
}

interface ErrorPlaceholderProps {
  message?: string;
  error?: unknown;
  onRetry?: () => void;
  retryLabel?: string;
}

export function TableError({
  message,
  error,
  onRetry,
  retryLabel,
}: ErrorPlaceholderProps) {
  const details = error ? getApiErrorDetails(error, message) : null;
  const displayMsg = message ?? details?.message ?? 'Unable to load data.';
  const displayCode = details?.code;
  const displayReason = details?.reason;

  return (
    <div className="flex min-h-60 flex-col items-center justify-center gap-4 p-8 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-squircle border border-danger/30 bg-danger/10 text-danger">
        <AlertCircle className="h-5 w-5" />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-semibold text-foreground">{displayMsg}</p>
        {(displayCode || displayReason) && (
          <div className="mt-2 rounded-squircle border border-danger/25 bg-danger/5 px-3 py-2 text-start font-mono text-xs text-danger">
            {displayCode && <p>Code: {displayCode}</p>}
            {displayReason && <p>Reason: {displayReason}</p>}
          </div>
        )}
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-squircle border border-danger/30 px-4 py-2 text-xs font-semibold text-danger transition-all hover:bg-danger/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/50 cursor-pointer"
        >
          {retryLabel ?? 'Retry'}
        </button>
      )}
    </div>
  );
}

export interface ColumnDef<T> {
  key: string;
  header: React.ReactNode;
  className?: string;
  sortable?: boolean;
  sortKey?: string;
  render: (item: T, index: number) => React.ReactNode;
}

type RecordCellProps = {
  role?: string;
  'data-record-cell'?: string;
  'data-record-label'?: string;
  'data-record-wide'?: string;
  'data-column'?: string;
};

function isSelectionColumn(key: string) {
  return key === 'selection' || key === 'select';
}

interface DataTableShellProps<T> {
  columns: ColumnDef<T>[];
  data: T[];
  keyExtractor: (item: T) => string;
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  errorMessage?: string;
  emptyMessage?: string;
  loadingMessage?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
  enableSelection?: boolean;
  isRowSelectable?: (item: T) => boolean;
  selectedKeys?: string[];
  onSelectedKeysChange?: (keys: string[]) => void;
  mobileCourseList?: boolean;
  mobileCards?: { summary?: string[]; identity?: string; wide?: string[]; sortInToolbar?: boolean };
  selectionLabels?: {
    all: string;
    row: (item: T) => string;
    details: (item: T) => string;
  };
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  onSortChange?: (field: string, order: 'asc' | 'desc') => void;
  bulkActions?: {
    label: string;
    onClick: (keys: string[]) => void | Promise<void>;
    variant?: 'default' | 'destructive' | 'outline' | 'secondary';
    icon?: React.ReactNode;
  }[];
}

export function DataTableShell<T>({
  columns,
  data,
  keyExtractor,
  isLoading,
  isError,
  error,
  errorMessage,
  emptyMessage,
  loadingMessage,
  onRetry,
  retryLabel,
  className,
  enableSelection = false,
  isRowSelectable,
  selectedKeys = [],
  onSelectedKeysChange,
  mobileCourseList = false,
  mobileCards,
  selectionLabels,
  sortBy,
  sortOrder,
  onSortChange,
  bulkActions = [],
}: DataTableShellProps<T>) {
  const t = useTranslations('common.table');
  const [expandedRows, setExpandedRows] = React.useState<Set<string>>(() => new Set());
  const allKeys = (isRowSelectable ? data.filter(isRowSelectable) : data).map(keyExtractor);
  const selectedSet = new Set(selectedKeys);
  const isAllSelected = allKeys.length > 0 && allKeys.every((key) => selectedSet.has(key));
  const isSomeSelected = !isAllSelected && allKeys.some((key) => selectedSet.has(key));
  const hasMobileDetails = Boolean(mobileCards?.summary && columns.some(
    (column) => column.key !== 'actions' && !isSelectionColumn(column.key) && !mobileCards.summary?.includes(column.key),
  ));
  const selectAllLabel = selectionLabels?.all ?? t('selectAll');

  const toggleAll = () => {
    if (!onSelectedKeysChange) return;
    const visibleKeys = new Set(allKeys);
    onSelectedKeysChange(isAllSelected
      ? selectedKeys.filter((key) => !visibleKeys.has(key))
      : [...new Set([...selectedKeys, ...allKeys])]);
  };

  const toggleOne = (key: string) => {
    if (!onSelectedKeysChange) return;
    onSelectedKeysChange(
      selectedKeys.includes(key)
        ? selectedKeys.filter((selectedKey) => selectedKey !== key)
        : [...selectedKeys, key],
    );
  };

  return (
    <GlassCard className={cn('min-w-0 max-w-full p-0', className)}>
      {enableSelection && selectedKeys.length > 0 && bulkActions.length > 0 && (
        <div className="flex flex-col gap-2 border-b border-border/70 bg-primary/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-xs font-semibold text-foreground">
            {t('selected', { count: selectedKeys.length })}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {bulkActions.map((action) => (
              <button
                key={action.label}
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  action.onClick(selectedKeys);
                }}
                className={cn(
                  'inline-flex min-h-9 items-center gap-1.5 rounded-squircle border px-3 py-1.5 text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 cursor-pointer',
                  action.variant === 'destructive'
                    ? 'border-danger/30 bg-danger/15 text-danger hover:bg-danger/25'
                    : action.variant === 'secondary'
                      ? 'border-border bg-secondary/60 text-secondary-foreground hover:bg-secondary/80'
                      : 'border-primary/30 bg-primary/90 text-primary-foreground hover:bg-primary-hover',
                )}
              >
                {action.icon}
                {action.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {isLoading ? (
        <TableLoading message={loadingMessage} />
      ) : isError ? (
        <TableError
          message={errorMessage}
          error={error}
          onRetry={onRetry}
          retryLabel={retryLabel}
        />
      ) : data.length === 0 ? (
        <TableEmpty message={emptyMessage} />
      ) : (
          <Table className={cn(mobileCourseList && 'control-course-list', mobileCards && 'admin-record-table')} role="table">
            <TableHeader className="border-b border-border/70 bg-surface/45" role="rowgroup">
              <TableRow className="hover:bg-transparent" role="row">
                {enableSelection && (
                  <TableHead className="w-12 px-4 py-3 text-center" data-column="selection" role="columnheader">
                    <Checkbox
                      aria-label={selectAllLabel}
                      disabled={allKeys.length === 0}
                      checked={isAllSelected ? true : isSomeSelected ? "indeterminate" : false}
                      onCheckedChange={toggleAll}
                      className="mx-auto"
                    />
                    {mobileCourseList && <span className="control-course-select-label">{selectionLabels?.all}</span>}
                    {mobileCards && <span className="admin-record-mobile-only" aria-hidden="true">{selectAllLabel}</span>}
                  </TableHead>
                )}
                {columns.map((column) => {
                  const fieldKey = column.sortKey || column.key;
                  const isSorted = Boolean(column.sortable && sortBy === fieldKey);
                  const nextOrder = isSorted && sortOrder === 'asc' ? 'desc' : 'asc';

                  return (
                    <TableHead
                      key={column.key}
                      data-column={mobileCourseList ? column.key : mobileCards && isSelectionColumn(column.key) ? 'selection' : undefined}
                      data-record-sort={mobileCards && !mobileCards.sortInToolbar && column.sortable && onSortChange ? '' : undefined}
                      role="columnheader"
                      aria-sort={isSorted ? (sortOrder === 'desc' ? 'descending' : 'ascending') : undefined}
                      className={cn('px-4 py-3 text-start text-xs font-semibold text-foreground whitespace-nowrap', column.className)}
                    >
                      {column.sortable && onSortChange ? (
                        <>
                          {mobileCards?.sortInToolbar && <span className="md:hidden">{column.header}</span>}
                          <button
                            type="button"
                            onClick={() => onSortChange(fieldKey, nextOrder)}
                            className={cn(
                              'group inline-flex items-center gap-1.5 transition-all cursor-pointer select-none rounded-squircle -ms-1 px-2 py-1 hover:bg-secondary/60 hover:text-foreground whitespace-nowrap',
                              mobileCards?.sortInToolbar && 'max-md:hidden',
                              isSorted ? 'bg-primary/10 text-primary font-bold border border-primary/25 shadow-2xs' : 'text-foreground',
                            )}
                            title={t(nextOrder === 'asc' ? 'sortAscending' : 'sortDescending')}
                          >
                            <span className="whitespace-nowrap">{column.header}</span>
                            {isSorted ? (
                              sortOrder === 'asc' ? (
                                <ArrowUp className="h-3.5 w-3.5 text-primary shrink-0" />
                              ) : (
                                <ArrowDown className="h-3.5 w-3.5 text-primary shrink-0" />
                              )
                            ) : (
                              <ArrowUpDown className="h-3.5 w-3.5 opacity-40 group-hover:opacity-100 transition-opacity shrink-0" />
                            )}
                          </button>
                        </>
                      ) : (
                        <span className="whitespace-nowrap">{column.header}</span>
                      )}
                    </TableHead>
                  );
                })}
                {hasMobileDetails && (
                  <TableHead className="admin-record-mobile-only" role="columnheader" scope="col">
                    {t('details')}
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody role="rowgroup">
              {data.map((item, index) => {
                const key = keyExtractor(item);
                const isSelected = selectedSet.has(key);
                const expanded = expandedRows.has(key);

                return (
                  <TableRow
                    key={key}
                    role="row"
                    data-record-selected={mobileCards && isSelected ? '' : undefined}
                    data-expanded={mobileCourseList || hasMobileDetails ? expanded : undefined}
                    className={cn(
                      'border-b border-border/50 text-sm transition-colors hover:bg-surface/40',
                      isSelected && 'bg-primary/5 hover:bg-primary/10',
                    )}
                  >
                    {enableSelection && (
                      <td
                        className="w-12 px-4 py-3 text-center"
                        data-column="selection"
                        data-record-cell={mobileCards ? 'selection' : undefined}
                        role="cell"
                      >
                        {(!isRowSelectable || isRowSelectable(item)) && (
                          <Checkbox
                            aria-label={selectionLabels?.row(item) ?? t('selectRow', { row: index + 1 })}
                            checked={isSelected}
                            onCheckedChange={() => toggleOne(key)}
                            className="mx-auto"
                          />
                        )}
                      </td>
                    )}
                    {columns.map((column) => {
                      const cell = column.render(item, index);
                      if (mobileCards && React.isValidElement<RecordCellProps>(cell)) {
                        const selection = isSelectionColumn(column.key);
                        const kind = selection ? 'selection'
                          : column.key === 'actions' ? 'actions'
                          : column.key === mobileCards.identity ? 'identity'
                            : mobileCards.summary && !mobileCards.summary.includes(column.key) ? 'extra' : 'field';
                        return (
                          <React.Fragment key={column.key}>
                            {React.cloneElement(cell, {
                              role: 'cell',
                              'data-column': selection ? 'selection' : undefined,
                              'data-record-cell': kind,
                              'data-record-wide': mobileCards.wide?.includes(column.key) ? '' : undefined,
                              'data-record-label': (kind === 'field' || kind === 'extra') && typeof column.header === 'string'
                                ? column.header : undefined,
                            })}
                          </React.Fragment>
                        );
                      }
                      return (
                        <React.Fragment key={column.key}>
                          {mobileCourseList && React.isValidElement<{
                            'data-column'?: string;
                            'data-mobile-label'?: string;
                            role?: string;
                          }>(cell)
                            ? React.cloneElement(cell, {
                                'data-column': column.key,
                                'data-mobile-label': typeof column.header === 'string' ? column.header : undefined,
                                role: 'cell',
                              })
                            : cell}
                        </React.Fragment>
                      );
                    })}
                    {(mobileCourseList || hasMobileDetails) && (
                      <TableCell
                        data-column={mobileCourseList ? 'details' : undefined}
                        data-record-cell={hasMobileDetails ? 'details' : undefined}
                        className={hasMobileDetails ? 'admin-record-mobile-only' : undefined}
                        role="cell"
                      >
                        <button
                          type="button"
                          aria-label={selectionLabels?.details(item) ?? t('rowDetails', { row: index + 1 })}
                          aria-expanded={expanded}
                          className="flex size-11 cursor-pointer items-center justify-center rounded-squircle border border-border bg-background/60 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                          onClick={() => setExpandedRows((current) => {
                            const next = new Set(current);
                            if (next.has(key)) next.delete(key);
                            else next.add(key);
                            return next;
                          })}
                        >
                          <ChevronDown aria-hidden="true" className={cn('size-4 motion-safe:transition-transform', expanded && 'rotate-180')} />
                        </button>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
      )}
    </GlassCard>
  );
}
