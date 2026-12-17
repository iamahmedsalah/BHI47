"use client";

import React from "react";
import { useDebouncedSearch } from '@/hooks/use-debounced-search';
import { Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { GlassCard } from "@/components/ui/glass-card";
import { cn } from "@/lib/cn";

interface FilterBarProps {
  /** Search input value */
  search: string;
  /** Search input change handler */
  onSearchChange: (value: string) => void;
  /** Placeholder text for the search field */
  searchPlaceholder?: string;
  /** Additional filter controls rendered inline */
  children?: React.ReactNode;
  /** Extra classNames */
  className?: string;
  /** Let longer feature filters wrap without shrinking their labels. */
  wrapFilters?: boolean;
  compact?: boolean;
  feedback?: React.ReactNode;
}

export function FilterBar({
  search,
  onSearchChange,
  searchPlaceholder = "Search...",
  children,
  className,
  wrapFilters = false,
  compact = false,
  feedback,
}: FilterBarProps) {
  const t = useTranslations('common');
  const [localSearch, setLocalSearch] = useDebouncedSearch(search, onSearchChange);

  const handleClear = () => {
    setLocalSearch("", true);
  };

  return (
    <GlassCard
      className={cn(
        compact ? "p-3" : "p-4",
        compact && "[&_input]:h-9 [&_button[aria-haspopup=listbox]]:h-9",
        className,
      )}
    >
      <div
        className={cn(
          "flex flex-col gap-3 lg:flex-row",
          compact ? "lg:items-start" : "lg:items-center",
        )}
      >
        <div
          className={cn(
            "relative min-w-0 shrink-0",
            compact
              ? "w-full lg:w-56"
              : "w-full flex-1 lg:max-w-xs xl:max-w-sm",
          )}
        >
          <Search className="pointer-events-none absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            aria-label={searchPlaceholder}
            value={localSearch}
            onChange={(event) => setLocalSearch(event.target.value)}
            placeholder={searchPlaceholder}
            className="h-10 w-full min-w-0 border-border bg-surface/50 pe-10 ps-11 text-sm text-foreground placeholder:text-muted-foreground hover:bg-surface/70 focus-visible:ring-1 focus-visible:ring-primary lg:min-w-56"
          />
          {localSearch && (
            <button
              type="button"
              onClick={handleClear}
              className="absolute end-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-squircle text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground sm:end-3 sm:size-6"
              aria-label={t('clearSearch')}
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          )}
        </div>

        {children && (
          <div
            className={cn(
              compact
                ? "grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] items-start gap-2 [&>*]:w-full [&>*]:min-w-0"
                : "flex min-w-0 flex-row flex-wrap items-center gap-2 max-sm:[&>*]:min-w-0 max-sm:[&>*]:max-w-full lg:justify-end",
              !compact && (wrapFilters ? "min-w-0 flex-1" : "lg:flex-nowrap"),
            )}
          >
            {children}
          </div>
        )}
      </div>
      {feedback}
    </GlassCard>
  );
}
