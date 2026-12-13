"use client";

import * as Popover from "@radix-ui/react-popover";
import { MessageSquareText, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

const noteClass = "ms-auto flex w-full min-w-0 items-start gap-2.5 rounded-xl border px-3 py-2 text-start sm:max-w-72 sm:flex-[0_1_14rem]";

export function ControlReviewNote({ reason }: { reason?: string | null }) {
  const locale = useLocale();
  const t = useTranslations("control");
  const common = useTranslations("common");
  const title = t("reviewNote");
  const text = reason?.trim();
  const [openMode, setOpenMode] = useState<"preview" | "pinned" | null>(null);
  const preview = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restoreFocus = useRef(false);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  function showPreview() {
    clearTimeout(closeTimer.current);
    const previewElement = preview.current;
    if (previewElement && (previewElement.scrollWidth > previewElement.clientWidth || text?.includes("\n"))) {
      setOpenMode((current) => current ?? "preview");
    }
  }

  function closePreview() {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      setOpenMode((current) => current === "preview" ? null : current);
    }, 180);
  }

  function pin() {
    clearTimeout(closeTimer.current);
    restoreFocus.current = true;
    setOpenMode("pinned");
  }

  function close() {
    clearTimeout(closeTimer.current);
    setOpenMode(null);
  }

  const previewContent = (
    <>
      <span className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-squircle",
        text ? "bg-info/10 text-info" : "bg-muted/40 text-muted-foreground",
      )}>
        <MessageSquareText aria-hidden="true" className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-start text-xs font-semibold", text ? "text-info" : "text-muted-foreground")}>
          {title}
        </span>
        <span ref={preview} dir="auto" className={cn(
          "block truncate text-start text-xs leading-5",
          text ? "text-foreground" : "text-muted-foreground",
        )}>
          {text || t("noReviewNotes")}
        </span>
      </span>
    </>
  );

  if (!text) {
    return (
      <div data-control-review-note="" className={cn(noteClass, "border-border/70 bg-card/40")}>
        {previewContent}
      </div>
    );
  }

  return (
    <Popover.Root open={openMode !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant={null}
          size="sm"
          aria-label={title}
          data-control-review-note=""
          onPointerEnter={(event) => { if (event.pointerType === "mouse") showPreview(); }}
          onPointerLeave={closePreview}
          onClick={(event) => {
            event.preventDefault();
            if (openMode === "pinned") close();
            else pin();
          }}
          className={cn(noteClass, "h-auto justify-start border-info/25 bg-info/5 hover:bg-info/10")}
        >
          {previewContent}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          dir={locale === "ar" ? "rtl" : "ltr"}
          aria-label={title}
          align="end"
          side="top"
          sideOffset={8}
          collisionPadding={12}
          onPointerEnter={() => clearTimeout(closeTimer.current)}
          onPointerLeave={closePreview}
          onFocusCapture={() => { if (openMode === "preview") pin(); }}
          onOpenAutoFocus={(event) => { if (!restoreFocus.current) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            if (!restoreFocus.current) event.preventDefault();
            restoreFocus.current = false;
          }}
          className="z-[70] flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-80 max-w-[var(--radix-popover-content-available-width)] flex-col overflow-hidden rounded-xl border border-info/25 bg-popover text-start text-popover-foreground shadow-xl"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border/70 ps-3 pe-1 py-1">
            <span className="min-w-0 flex-1 text-sm font-semibold text-info">{title}</span>
            <Popover.Close asChild>
              <Button type="button" variant="close" aria-label={common("close")}>
                <X aria-hidden="true" />
              </Button>
            </Popover.Close>
          </div>
          <p
            dir="auto"
            tabIndex={0}
            className="min-h-0 overflow-auto overscroll-contain whitespace-pre-wrap wrap-anywhere p-3 text-start text-sm leading-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {text}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
