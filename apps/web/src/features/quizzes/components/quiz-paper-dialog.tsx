'use client';

import { useEffect, useRef, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Download, FileText, ImageDown, Loader2, Printer, ZoomIn } from 'lucide-react';
import { getLocalizedStaffRawName } from '@student-portal/shared';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import type { QuizItem } from '../api';
import { downloadQuizPaper, fitQuizPaper, prepareQuizPaper, quizPaperDocument, quizPaperTitle, type QuizPaperKind } from '../quiz-paper';

interface PaperProps {
  quiz: QuizItem;
  isAr: boolean;
}

export function QuizPaperDialog({ onClose, returnFocus, ...props }: PaperProps & {
  onClose?: () => void;
  returnFocus?: HTMLElement;
}) {
  const { isAr } = props;
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={Boolean(onClose) || open} onOpenChange={(next) => {
      if (onClose && !next) onClose();
      else setOpen(next);
    }}>
      {!onClose && <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <FileText aria-hidden="true" />{isAr ? 'ورقة الطباعة' : 'Print sheet'}
        </Button>
      </DialogTrigger>}
      {(onClose || open) && <QuizPaperPreview {...props} returnFocus={returnFocus} />}
    </Dialog>
  );
}

function QuizPaperPreview({ quiz, isAr, returnFocus }: PaperProps & { returnFocus?: HTMLElement }) {
  const creatorName = getLocalizedStaffRawName({
    name: quiz.creatorName, nameAr: quiz.creatorNameAr, nameEn: quiz.creatorNameEn,
  }, isAr ? 'ar' : 'en');
  const course = `${quiz.courseCode} - ${(isAr ? quiz.courseNameAr : quiz.courseNameEn) || quiz.courseName}`;
  const [kind, setKind] = useState<QuizPaperKind>('answer-key');
  const title = quizPaperTitle(isAr, kind);
  const [doc, setDoc] = useState<Document>();
  const [pageCount, setPageCount] = useState(0);
  const [issues, setIssues] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const [pngPage, setPngPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const preparing = !pageCount && !issues.length;
  const cannotPrepare = isAr ? 'تعذّر تجهيز ورقة الطباعة.' : 'The print sheet could not be prepared.';

  useEffect(() => {
    const viewport = frame.current;
    if (!doc || !viewport) return;
    const abort = new AbortController();
    const urls = new Map<string, string>();
    void prepareQuizPaper(doc, quiz, creatorName, course, isAr, kind, abort.signal, urls).then((result) => {
      if (abort.signal.aborted) return;
      setIssues(result.issues);
      setPageCount(result.pages);
    }).catch(() => {
      if (!abort.signal.aborted) setIssues([cannotPrepare]);
    });
    return () => {
      abort.abort();
      for (const url of urls.values()) URL.revokeObjectURL(url);
    };
  }, [doc, quiz, creatorName, course, isAr, kind, retry, cannotPrepare]);

  useEffect(() => {
    const viewport = frame.current;
    if (!doc || !viewport || !pageCount) return;
    const fit = () => fitQuizPaper(doc, viewport.clientWidth, actualSize);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [doc, pageCount, actualSize]);

  async function download(format: 'png' | 'pdf') {
    if (!doc || !pageCount || busy) return;
    setBusy(true);
    try {
      await downloadQuizPaper(doc, quiz, isAr, kind, format, pngPage);
    } catch {
      toast.error(isAr ? 'تعذّر تنزيل الورقة. جرّب مرة تانية.' : 'The sheet could not be downloaded. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent onCloseAutoFocus={(event) => {
      if (returnFocus?.isConnected) {
        event.preventDefault();
        returnFocus.focus();
      }
    }} dir={isAr ? 'rtl' : 'ltr'} className="flex max-h-[92dvh] max-w-5xl flex-col overflow-hidden p-4 sm:p-6">
      <DialogHeader className="pe-8">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {isAr ? 'معاينة ورقة A4 وتنزيلها أو طباعتها.' : 'Preview, download, or print the A4 sheet.'}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={isAr ? 'نوع الورقة' : 'Paper type'}
          className="flex gap-1 rounded-lg border border-border bg-muted/40 p-1">
          {(['questions', 'answer-key'] as const).map((option) => (
            <Button key={option} type="button" size="sm" variant={kind === option ? 'secondary' : 'ghost'}
              aria-pressed={kind === option} disabled={busy} onClick={() => {
                if (option === kind) return;
                setDoc(undefined);
                setPageCount(0);
                setIssues([]);
                setPngPage(0);
                setKind(option);
              }}>
              {option === 'questions' ? (isAr ? 'ورقة الأسئلة' : 'Question paper') : (isAr ? 'نموذج الإجابة' : 'Answer key')}
            </Button>
          ))}
        </div>
        <Button type="button" size="sm" onClick={() => frame.current?.contentWindow?.print()} disabled={!pageCount || busy}>
          <Printer aria-hidden="true" />{isAr ? 'طباعة' : 'Print'}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void download('pdf')} disabled={!pageCount || busy}>
          <Download aria-hidden="true" />{isAr ? 'تنزيل PDF' : 'Download PDF'}
        </Button>
        <div className="flex items-center gap-2">
          {pageCount > 1 && <PaperDropdown
            label={isAr ? 'صفحة الصورة' : 'Image page'}
            value={String(pngPage)}
            isAr={isAr}
            options={Array.from({ length: pageCount }, (_, index) => ({
              value: String(index),
              label: `${isAr ? 'صفحة' : 'Page'} ${index + 1}`,
            }))}
            disabled={busy}
            onChange={(value) => setPngPage(Number(value))}
          />}
          <Button type="button" variant="outline" size="sm" onClick={() => void download('png')} disabled={!pageCount || busy}>
            <ImageDown aria-hidden="true" />{isAr ? 'تنزيل PNG' : 'Download PNG'}
          </Button>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!pageCount || busy}
          aria-pressed={actualSize} onClick={() => setActualSize((enabled) => !enabled)}>
          <ZoomIn aria-hidden="true" />{isAr ? 'الحجم الفعلي' : 'Actual size'}
        </Button>
        {busy && <PaperLoading>
          {isAr ? 'جاري تجهيز التنزيل…' : 'Preparing download…'}
        </PaperLoading>}
      </div>
      {issues.length > 0 && <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
        {issues.map((issue) => <p key={issue}>{issue}</p>)}
        <Button type="button" size="sm" variant="outline" onClick={() => { setIssues([]); setRetry((value) => value + 1); }}>
          {isAr ? 'إعادة المحاولة' : 'Retry'}
        </Button>
      </div>}
      <div hidden={issues.length > 0}
        className="relative h-[min(63dvh,56rem)] min-h-24 overflow-hidden rounded-md border border-border">
        {preparing && (
          <div className="absolute inset-0 flex items-center justify-center bg-muted/30 p-3">
            <PaperLoading>{isAr ? 'جاري تجهيز الورقة…' : 'Preparing the sheet…'}</PaperLoading>
          </div>
        )}
        <iframe
          key={kind}
          ref={frame}
          title={title}
          srcDoc={quizPaperDocument(isAr)}
          onLoad={(event) => setDoc(event.currentTarget.contentDocument ?? undefined)}
          tabIndex={preparing ? -1 : 0}
          aria-hidden={preparing}
          className={preparing ? 'invisible h-full w-full' : 'h-full w-full'}
        />
      </div>
    </DialogContent>
  );
}

function PaperLoading({ children }: { children: string }) {
  return (
    <p role="status" className="inline-flex max-w-full items-center gap-2 rounded-squircle border border-primary/20 bg-primary/5 px-3 py-2 text-sm text-foreground">
      <Loader2 className="size-4 shrink-0 text-primary motion-safe:animate-spin" aria-hidden="true" />
      {children}
    </p>
  );
}

function PaperDropdown({ label, value, isAr, options, disabled, onChange }: {
  label: string;
  value: string;
  isAr: boolean;
  options: { value: string; label: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <DropdownMenu.Root dir={isAr ? 'rtl' : 'ltr'}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={label} aria-description={selected?.label} title={label} disabled={disabled}>
          {selected?.label}
          <ChevronDown className="opacity-70" aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={5}
          className="z-[70] min-w-[var(--radix-dropdown-menu-trigger-width)] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl">
          <DropdownMenu.RadioGroup value={value} onValueChange={(next) => {
            const option = options.find((item) => item.value === next);
            if (option) onChange(option.value);
          }}>
            {options.map((option) => (
              <DropdownMenu.RadioItem key={option.value} value={option.value}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-primary/10 data-[highlighted]:text-primary">
                {option.label}
                <span className="size-4 text-primary" aria-hidden="true">
                  <DropdownMenu.ItemIndicator><Check className="size-4" /></DropdownMenu.ItemIndicator>
                </span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
