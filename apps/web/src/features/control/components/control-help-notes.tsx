"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle, Calculator, Eye, Info } from "lucide-react";
import { HelpNote } from "@/components/ui/help-note";
import { cn } from "@/lib/cn";

const schemeNote = {
  title: "schemeHelpTitle",
  body: "schemeHelpBody",
  icon: Calculator,
  tone: "sky",
} as const;

const workbookNotes = [
  {
    title: "entryHelpTitle",
    body: "entryHelpBody",
    icon: Info,
    tone: "teal",
  },
  {
    title: "freezeHelpTitle",
    body: "freezeHelpBody",
    icon: AlertTriangle,
    tone: "amber",
  },
  {
    title: "visibilityHelpTitle",
    body: "visibilityHelpBody",
    icon: Eye,
    tone: "violet",
  },
] as const;

export function ControlHelpNotes({ scheme = false }: { scheme?: boolean }) {
  const t = useTranslations("control");
  const notes = scheme ? [schemeNote, ...workbookNotes] : workbookNotes;

  return (
    <div className="@container" data-control-help-notes="">
      <div className={cn("grid items-start gap-2", scheme ? "@sm:grid-cols-2" : "@lg:grid-cols-3")}>
        {notes.map(({ title, body, icon: Icon, tone }) => (
          <HelpNote
            key={title}
            title={t(title)}
            icon={<Icon aria-hidden="true" />}
            tone={tone}
            triggerClassName="md:w-full"
          >
            <p className="whitespace-pre-line">{t(body)}</p>
          </HelpNote>
        ))}
      </div>
    </div>
  );
}
