"use client";

import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Info } from "lucide-react";
import { useLocale } from "next-intl";
import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

const toneClasses = {
  sky: "[--help-note-accent:var(--color-sky-400)]",
  teal: "[--help-note-accent:var(--color-teal-400)]",
  amber: "[--help-note-accent:var(--warning)]",
  violet: "[--help-note-accent:var(--color-violet-400)]",
};

export function HelpNote({
  title,
  children,
  icon,
  tone,
  className,
  triggerClassName,
}: {
  title: ReactNode;
  children: ReactNode;
  icon?: ReactNode;
  tone?: keyof typeof toneClasses;
  className?: string;
  triggerClassName?: string;
}) {
  const locale = useLocale();
  const titleId = useId();

  return (
    <div className={cn("min-w-0 text-start", className)}>
      <Popover.Root>
        <Popover.Trigger asChild>
          <Button
            type="button"
            variant="help-note"
            size="sm"
            className={cn(
              "group h-auto w-full min-w-0 max-w-full justify-start whitespace-normal py-2 text-start font-semibold md:w-auto",
              tone && toneClasses[tone],
              triggerClassName,
            )}
          >
            {icon ?? <Info aria-hidden="true" />}
            <span className="min-w-0 wrap-anywhere">{title}</span>
            <ChevronDown
              className="ms-auto motion-safe:transition-transform group-data-[state=open]:rotate-180"
              aria-hidden="true"
            />
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            dir={locale === "ar" ? "rtl" : "ltr"}
            aria-labelledby={titleId}
            align="start"
            sideOffset={8}
            collisionPadding={12}
            className="z-[70] flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[34rem] max-w-[var(--radix-popover-content-available-width)] flex-col overflow-hidden rounded-xl border border-border bg-popover text-start text-popover-foreground shadow-xl"
          >
            <div id={titleId} className="shrink-0 wrap-anywhere border-b border-border/70 px-3 py-2.5 text-sm font-semibold">
              {title}
            </div>
            <div role="note" tabIndex={0} className="min-h-0 min-w-0 overflow-auto overscroll-contain p-3 text-xs leading-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
              {children}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
