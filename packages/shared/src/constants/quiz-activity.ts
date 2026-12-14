export const QUIZ_ACTIVITY_KINDS = [
  'hidden',
  'visible',
  'pagehide',
  'offline',
  'online',
  'hidden_offline',
  'pagehide_offline',
  'dialog_close',
  'dialog_close_offline',
  'print_screen',
] as const;

export type QuizActivityKind = (typeof QUIZ_ACTIVITY_KINDS)[number];

export interface QuizActivityEvent {
  id: string;
  kind: QuizActivityKind;
}

export const QUIZ_ACTIVITY_BATCH_SIZE = 20;
export const QUIZ_ACTIVITY_MAX_EVENTS = 256;
export const QUIZ_ACTIVITY_REPLAY_MS = 15 * 60_000;
export const QUIZ_INSTRUCTIONS_MAX_ELAPSED_MS = 30 * 60_000;
