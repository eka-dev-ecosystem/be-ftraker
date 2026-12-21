import { Resend } from "resend";
import Config from "../../config";
import logger from "../../utils/logger";

export interface EmailSendResult {
    skipped?: boolean;
    id?: string;
    error?: string;
}

let resendClient: Resend | null = null;

function getResendClient(): Resend | null {
    const key = Config.RESEND_API_KEY.trim();
    if (!key) return null;
    if (!resendClient) {
        resendClient = new Resend(key);
    }
    return resendClient;
}

function formatIdr(amount: number): string {
    return new Intl.NumberFormat("id-ID", {
        style: "currency",
        currency: "IDR",
        maximumFractionDigits: 0,
    }).format(amount || 0);
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export async function sendCreditReminderEmail(params: {
    to: string;
    userName?: string;
    creditTitle: string;
    provider?: string;
    installmentAmount: number;
    dueDateLabel: string;
    stage: "due_soon" | "due_today" | "test";
    paidInstallments?: number;
    totalInstallments?: number;
}): Promise<EmailSendResult> {
    const client = getResendClient();
    if (!client) {
        logger.debug(`[Resend] Skipped email to ${params.to}: RESEND_API_KEY is not configured.`);
        return { skipped: true };
    }

    const isDueToday = params.stage === "due_today";
    const isTest = params.stage === "test";
    const badgeLabel = isTest ? "TEST REMINDER" : isDueToday ? "DUE TODAY" : "DUE SOON";
    const badgeColor = isDueToday ? "#e11d48" : isTest ? "#4f46e5" : "#d97706";
    const badgeBg = isDueToday ? "#ffe4e6" : isTest ? "#e0e7ff" : "#fef3c7";

    const subject = isTest
        ? "FTraker Test: Credit Reminder Notification"
        : isDueToday
            ? `Payment Due Today: ${params.creditTitle} (${formatIdr(params.installmentAmount)})`
            : `Upcoming Payment: ${params.creditTitle} due ${params.dueDateLabel}`;

    const safeTitle = escapeHtml(params.creditTitle);
    const safeProvider = params.provider ? escapeHtml(params.provider) : "";
    const safeName = escapeHtml((params.userName || "there").split(" ")[0]);
    const progressText =
        params.totalInstallments && params.totalInstallments > 1
            ? `Installment ${(params.paidInstallments || 0) + 1} of ${params.totalInstallments}`
            : "Single Payment";
    const ctaUrl = `${Config.WEB_APP_URL}/credits`;

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#f8fafc;padding:24px;margin:0;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;padding:28px;">
    <div style="margin-bottom:16px;">
      <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:0.5px;color:${badgeColor};background:${badgeBg};">${badgeLabel}</span>
    </div>
    <h2 style="margin:0 0 8px 0;font-size:20px;color:#0f172a;">Hi ${safeName},</h2>
    <p style="margin:0 0 20px 0;font-size:14px;color:#475569;line-height:1.5;">
      ${isTest
          ? "This is a test credit reminder email from FTraker to confirm your Resend integration is active."
          : isDueToday
              ? "Your scheduled credit installment is due today. Mark it as paid once completed so your balance stays accurate."
              : "Here is a friendly reminder for your upcoming credit installment."}
    </p>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:20px;">
      <p style="margin:0 0 4px 0;font-size:16px;font-weight:700;color:#0f172a;">${safeTitle}</p>
      ${safeProvider ? `<p style="margin:0 0 12px 0;font-size:12px;color:#64748b;">${safeProvider}</p>` : ""}
      <p style="margin:0;font-size:22px;font-weight:800;color:#0f172a;">${formatIdr(params.installmentAmount)}</p>
      <p style="margin:6px 0 0 0;font-size:12px;color:#64748b;">${progressText} &middot; Due ${escapeHtml(params.dueDateLabel)}</p>
    </div>
    <a href="${ctaUrl}" style="display:inline-block;background:#10b981;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 20px;border-radius:10px;">
      Open Credits &amp; Pay
    </a>
    <hr style="border:none;border-top:1px solid #f1f5f9;margin:24px 0 12px 0;" />
    <p style="margin:0;font-size:11px;color:#94a3b8;text-align:center;">Sent by FTraker Credit Reminders</p>
  </div>
</body>
</html>`.trim();

    try {
        const result = await client.emails.send({
            from: Config.RESEND_FROM_EMAIL,
            to: params.to,
            subject,
            html,
        });

        if (result.error) {
            logger.error(`[Resend] Error sending email to ${params.to}: ${result.error.message}`);
            return { error: result.error.message };
        }

        logger.info(`[Resend] Credit reminder email sent to ${params.to} (id=${result.data?.id})`);
        return { id: result.data?.id };
    } catch (err) {
        logger.error(`[Resend] Exception sending email to ${params.to}: ${(err as Error).message}`);
        return { error: (err as Error).message };
    }
}
