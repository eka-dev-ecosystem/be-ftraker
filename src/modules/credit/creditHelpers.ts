import { toZonedTime } from "date-fns-tz";

export type CreditReminderStatus =
    | "overdue"
    | "due_today"
    | "due_soon"
    | "upcoming"
    | "completed"
    | "cancelled";

export interface EnrichedCredit {
    [key: string]: any;
    totalAmount: number;
    daysUntilDue: number | null;
    reminderStatus: CreditReminderStatus;
    remainingInstallments: number;
    paidAmount: number;
    remainingAmount: number;
    progressPercentage: number;
}

export interface CreditSummary {
    activeCount: number;
    overdueCount: number;
    dueTodayCount: number;
    dueSoonCount: number;
    urgentCount: number;
    totalOutstanding: number;
    dueThisMonthTotal: number;
    urgentCredits: EnrichedCredit[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Returns UTC midnight representing today's calendar date in the given timezone.
 */
export function getTodayCalendarUtc(timezone: string = "UTC", referenceNow: Date = new Date()): Date {
    const zoned = toZonedTime(referenceNow, timezone || "UTC");
    return new Date(Date.UTC(zoned.getFullYear(), zoned.getMonth(), zoned.getDate(), 0, 0, 0, 0));
}

/**
 * Parses a date input into UTC midnight for its calendar day.
 * When input is omitted, uses today's date in the given timezone.
 */
export function parseCalendarDate(input: string | Date | undefined | null, timezone: string = "UTC"): Date {
    if (!input) {
        return getTodayCalendarUtc(timezone);
    }
    if (input instanceof Date) {
        if (isNaN(input.getTime())) {
            return getTodayCalendarUtc(timezone);
        }
        return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate(), 0, 0, 0, 0));
    }
    const str = String(input).trim();
    const ymdMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymdMatch) {
        const y = parseInt(ymdMatch[1], 10);
        const m = parseInt(ymdMatch[2], 10) - 1;
        const d = parseInt(ymdMatch[3], 10);
        return new Date(Date.UTC(y, m, d, 0, 0, 0, 0));
    }
    const parsed = new Date(str);
    if (isNaN(parsed.getTime())) {
        return getTodayCalendarUtc(timezone);
    }
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate(), 0, 0, 0, 0));
}

/**
 * Advances a calendar UTC date by `deltaMonths` while clamping the day of month
 * to `dueDay` (or the target month's last day), preventing drift like Jan 31 -> Feb 28 -> Mar 28.
 */
export function advanceDueDateByMonths(currentDueDate: Date, dueDay: number, deltaMonths: number): Date {
    const baseYear = currentDueDate.getUTCFullYear();
    const baseMonth = currentDueDate.getUTCMonth();
    const rawMonth = baseMonth + deltaMonths;

    const targetYear = baseYear + Math.floor(rawMonth / 12);
    const normMonth = ((rawMonth % 12) + 12) % 12;

    const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, normMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(Math.max(1, Math.floor(dueDay)), lastDayOfTargetMonth);

    return new Date(Date.UTC(targetYear, normMonth, clampedDay, 0, 0, 0, 0));
}

/**
 * Enriches a plain Credit object with computed reminder status and payment progress fields.
 */
export function enrichCreditWithReminder(credit: any, todayUtc: Date): EnrichedCredit {
    const obj = typeof credit?.toObject === "function" ? credit.toObject() : { ...credit };

    const installmentAmount = Number(obj.installmentAmount || 0);
    const totalInstallments = Math.max(1, Number(obj.totalInstallments || 1));
    const paidInstallments = Math.max(0, Number(obj.paidInstallments || 0));
    const totalAmount = Number(obj.totalAmount || installmentAmount * totalInstallments);
    const status: "active" | "completed" | "cancelled" = obj.status || "active";
    const reminderDaysBefore = Number(obj.reminderDaysBefore ?? 3);

    const payments = Array.isArray(obj.payments) ? obj.payments : [];
    const loggedPaidTotal = payments.reduce((sum: number, p: any) => sum + Number(p?.amount || 0), 0);
    const loggedInstallmentsCount = payments.reduce(
        (sum: number, p: any) => sum + Math.max(1, Number(p?.installmentsCovered || 1)),
        0
    );
    const prePaidCount = Math.max(0, paidInstallments - loggedInstallmentsCount);
    const paidAmount = loggedPaidTotal + prePaidCount * installmentAmount;

    const remainingInstallments = Math.max(0, totalInstallments - paidInstallments);
    const remainingAmount = status === "active" ? remainingInstallments * installmentAmount : 0;
    const progressPercentage = totalInstallments > 0
        ? Math.min(100, Math.round((paidInstallments / totalInstallments) * 100))
        : 0;

    let daysUntilDue: number | null = null;
    let reminderStatus: CreditReminderStatus = "upcoming";

    if (status === "completed") {
        reminderStatus = "completed";
    } else if (status === "cancelled") {
        reminderStatus = "cancelled";
    } else if (obj.nextDueDate) {
        const dueUtc = parseCalendarDate(obj.nextDueDate);
        const todayMidnight = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate());
        const dueMidnight = Date.UTC(dueUtc.getUTCFullYear(), dueUtc.getUTCMonth(), dueUtc.getUTCDate());
        daysUntilDue = Math.round((dueMidnight - todayMidnight) / MS_PER_DAY);

        if (daysUntilDue < 0) {
            reminderStatus = "overdue";
        } else if (daysUntilDue === 0) {
            reminderStatus = "due_today";
        } else if (daysUntilDue <= reminderDaysBefore) {
            reminderStatus = "due_soon";
        } else {
            reminderStatus = "upcoming";
        }
    }

    return {
        ...obj,
        totalAmount,
        installmentAmount,
        totalInstallments,
        paidInstallments,
        reminderDaysBefore,
        daysUntilDue,
        reminderStatus,
        remainingInstallments,
        paidAmount,
        remainingAmount,
        progressPercentage,
    };
}

/**
 * Builds an aggregate summary of credit obligations and urgent reminders for the Dashboard and Credits screen.
 */
export function buildCreditSummary(
    rawCredits: any[],
    timezone: string = "UTC",
    referenceNow: Date = new Date()
): CreditSummary {
    const todayUtc = getTodayCalendarUtc(timezone, referenceNow);
    const endOfCurrentMonthUtc = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth() + 1, 0, 23, 59, 59, 999);

    let activeCount = 0;
    let overdueCount = 0;
    let dueTodayCount = 0;
    let dueSoonCount = 0;
    let totalOutstanding = 0;
    let dueThisMonthTotal = 0;
    const urgentList: EnrichedCredit[] = [];

    for (const raw of rawCredits) {
        const enriched = enrichCreditWithReminder(raw, todayUtc);
        if (enriched.status !== "active") continue;

        activeCount++;
        totalOutstanding += enriched.remainingAmount;

        if (enriched.nextDueDate) {
            const dueUtc = parseCalendarDate(enriched.nextDueDate);
            if (dueUtc.getTime() <= endOfCurrentMonthUtc) {
                dueThisMonthTotal += enriched.installmentAmount;
            }
        }

        if (enriched.reminderStatus === "overdue") {
            overdueCount++;
            urgentList.push(enriched);
        } else if (enriched.reminderStatus === "due_today") {
            dueTodayCount++;
            urgentList.push(enriched);
        } else if (enriched.reminderStatus === "due_soon") {
            dueSoonCount++;
            urgentList.push(enriched);
        }
    }

    urgentList.sort((a, b) => {
        const aTime = a.nextDueDate ? parseCalendarDate(a.nextDueDate).getTime() : Number.MAX_SAFE_INTEGER;
        const bTime = b.nextDueDate ? parseCalendarDate(b.nextDueDate).getTime() : Number.MAX_SAFE_INTEGER;
        return aTime - bTime;
    });

    return {
        activeCount,
        overdueCount,
        dueTodayCount,
        dueSoonCount,
        urgentCount: overdueCount + dueTodayCount + dueSoonCount,
        totalOutstanding,
        dueThisMonthTotal,
        urgentCredits: urgentList.slice(0, 5),
    };
}
