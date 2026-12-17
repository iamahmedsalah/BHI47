import { isEmail, isFQDN } from 'class-validator';
import { brandedEmailSender } from './templates/email-content';

export interface SmtpConnection {
  host: string;
  port: number;
  user: string;
  pass: string;
}

type NotificationRoute = { from: string } & (
  | { provider: 'smtp'; smtp: SmtpConnection }
  | { provider: 'resend'; apiKey: string }
);

// Deliberately independent of the portal's OTP and support credentials.
export function notificationRoute(
  env: NodeJS.ProcessEnv,
): NotificationRoute | null {
  const provider = env.NOTIFICATION_EMAIL_PROVIDER?.trim().toLowerCase();
  const address = env.NOTIFICATION_EMAIL_FROM?.trim() ?? '';
  if (
    !isEmail(address) ||
    /[\r\n<>]/.test(address) ||
    /^(your-gmail@gmail\.com|onboarding@resend\.dev)$|@example\.(org|com|net)$|\.(test|invalid|example|local)$/i.test(
      address,
    )
  )
    return null;
  const from = brandedEmailSender(address, env.NOTIFICATION_EMAIL_NAME);
  if (provider === 'resend') {
    const apiKey = env.NOTIFICATION_RESEND_API_KEY?.trim();
    return apiKey ? { provider, from, apiKey } : null;
  }
  if (provider !== 'smtp') return null;
  const host = env.NOTIFICATION_SMTP_HOST?.trim() ?? '';
  const port = Number(env.NOTIFICATION_SMTP_PORT || '465');
  const user = env.NOTIFICATION_SMTP_USER?.trim();
  const pass = env.NOTIFICATION_SMTP_PASS;
  if (
    !isFQDN(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !user ||
    !pass?.trim()
  )
    return null;
  return { provider, from, smtp: { host, port, user, pass } };
}
