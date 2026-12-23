import assert from "node:assert/strict";
import {
    advanceDueDateByMonths,
    buildCreditSummary,
    enrichCreditWithReminder,
    parseCalendarDate,
} from "./creditHelpers";

// 1. Month-end clamping (non-leap year & leap year)
const jan31 = parseCalendarDate("2026-01-31");
const feb28 = advanceDueDateByMonths(jan31, 31, 1);
assert.equal(feb28.toISOString(), "2026-02-28T00:00:00.000Z", "Jan 31 + 1m -> Feb 28 (2026)");

const mar31 = advanceDueDateByMonths(feb28, 31, 1);
assert.equal(mar31.toISOString(), "2026-03-31T00:00:00.000Z", "Feb 28 (dueDay 31) + 1m -> Mar 31");

const jan31Leap = parseCalendarDate("2028-01-31");
const feb29Leap = advanceDueDateByMonths(jan31Leap, 31, 1);
assert.equal(feb29Leap.toISOString(), "2028-02-29T00:00:00.000Z", "Jan 31 + 1m -> Feb 29 (2028 leap year)");

// 2. Reminder status boundaries
const today = parseCalendarDate("2026-12-21");

const overdueCredit = enrichCreditWithReminder(
    {
        title: "SPayLater",
        installmentAmount: 500000,
        totalInstallments: 3,
        paidInstallments: 1,
        reminderDaysBefore: 3,
        nextDueDate: "2026-12-19T00:00:00.000Z",
        status: "active",
        payments: [{ amount: 500000 }],
    },
    today
);
assert.equal(overdueCredit.daysUntilDue, -2);
assert.equal(overdueCredit.reminderStatus, "overdue");
assert.equal(overdueCredit.remainingInstallments, 2);
assert.equal(overdueCredit.remainingAmount, 1000000);
assert.equal(overdueCredit.totalAmount, 1500000);
assert.equal(overdueCredit.progressPercentage, 33);

const dueTodayCredit = enrichCreditWithReminder(
    {
        title: "Kredivo",
        installmentAmount: 250000,
        totalInstallments: 1,
        paidInstallments: 0,
        reminderDaysBefore: 3,
        nextDueDate: "2026-12-21T00:00:00.000Z",
        status: "active",
        payments: [],
    },
    today
);
assert.equal(dueTodayCredit.daysUntilDue, 0);
assert.equal(dueTodayCredit.reminderStatus, "due_today");

const dueSoonCredit = enrichCreditWithReminder(
    {
        title: "Laptop Cicilan",
        installmentAmount: 1000000,
        totalInstallments: 12,
        paidInstallments: 4, // 4 pre-paid without payment log
        reminderDaysBefore: 3,
        nextDueDate: "2026-12-24T00:00:00.000Z",
        status: "active",
        payments: [],
    },
    today
);
assert.equal(dueSoonCredit.daysUntilDue, 3);
assert.equal(dueSoonCredit.reminderStatus, "due_soon");
assert.equal(dueSoonCredit.paidAmount, 4000000);
assert.equal(dueSoonCredit.remainingAmount, 8000000);

const upcomingCredit = enrichCreditWithReminder(
    {
        title: "Motor Cicilan",
        installmentAmount: 800000,
        totalInstallments: 24,
        paidInstallments: 2,
        reminderDaysBefore: 3,
        nextDueDate: "2027-01-10T00:00:00.000Z",
        status: "active",
        payments: [],
    },
    today
);
assert.equal(upcomingCredit.reminderStatus, "upcoming");

const completedCredit = enrichCreditWithReminder(
    {
        title: "Paid Off Bill",
        installmentAmount: 300000,
        totalInstallments: 3,
        paidInstallments: 3,
        reminderDaysBefore: 3,
        nextDueDate: null,
        status: "completed",
        payments: [],
    },
    today
);
assert.equal(completedCredit.reminderStatus, "completed");
assert.equal(completedCredit.remainingAmount, 0);
assert.equal(completedCredit.progressPercentage, 100);

// 3. Summary aggregation and urgent sorting
const refNow = new Date("2026-12-21T01:00:00.000Z"); // 2026-12-21 in UTC
const summary = buildCreditSummary(
    [
        {
            title: "Due Soon",
            installmentAmount: 1000000,
            totalInstallments: 6,
            paidInstallments: 0,
            reminderDaysBefore: 3,
            nextDueDate: "2026-12-24T00:00:00.000Z",
            status: "active",
            payments: [],
        },
        {
            title: "Overdue",
            installmentAmount: 500000,
            totalInstallments: 2,
            paidInstallments: 0,
            reminderDaysBefore: 3,
            nextDueDate: "2026-12-18T00:00:00.000Z",
            status: "active",
            payments: [],
        },
        {
            title: "Next Month",
            installmentAmount: 700000,
            totalInstallments: 10,
            paidInstallments: 0,
            reminderDaysBefore: 3,
            nextDueDate: "2027-01-05T00:00:00.000Z",
            status: "active",
            payments: [],
        },
        {
            title: "Done",
            installmentAmount: 200000,
            totalInstallments: 1,
            paidInstallments: 1,
            reminderDaysBefore: 3,
            nextDueDate: null,
            status: "completed",
            payments: [],
        },
    ],
    "UTC",
    refNow
);

assert.equal(summary.activeCount, 3);
assert.equal(summary.overdueCount, 1);
assert.equal(summary.dueTodayCount, 0);
assert.equal(summary.dueSoonCount, 1);
assert.equal(summary.urgentCount, 2);
assert.equal(summary.totalOutstanding, 6000000 + 1000000 + 7000000);
assert.equal(summary.dueThisMonthTotal, 1000000 + 500000);
assert.equal(summary.urgentCredits.length, 2);
assert.equal(summary.urgentCredits[0].title, "Overdue");
assert.equal(summary.urgentCredits[1].title, "Due Soon");

// 4. Full payoff paidAmount accounting (no double-counting)
const paidOffNoPrepaid = enrichCreditWithReminder(
    {
        title: "Laptop Full Payoff",
        installmentAmount: 1000000,
        totalInstallments: 6,
        paidInstallments: 6,
        reminderDaysBefore: 3,
        nextDueDate: null,
        status: "completed",
        payments: [
            { installmentNumber: 1, installmentsCovered: 1, isFullPayoff: false, amount: 1000000 },
            { installmentNumber: 2, installmentsCovered: 5, isFullPayoff: true, amount: 5000000 },
        ],
    },
    today
);
assert.equal(paidOffNoPrepaid.paidAmount, 6000000, "Full payoff without prepaid should sum to exact 6M");
assert.equal(paidOffNoPrepaid.remainingAmount, 0);
assert.equal(paidOffNoPrepaid.remainingInstallments, 0);
assert.equal(paidOffNoPrepaid.progressPercentage, 100);

const paidOffWithPrepaid = enrichCreditWithReminder(
    {
        title: "Phone Full Payoff With Prepaid",
        installmentAmount: 500000,
        totalInstallments: 6,
        paidInstallments: 6,
        reminderDaysBefore: 3,
        nextDueDate: null,
        status: "completed",
        payments: [
            // 2 months pre-paid before tracking, 1 normal payment, 1 full payoff covering last 3 months
            { installmentNumber: 3, installmentsCovered: 1, isFullPayoff: false, amount: 500000 },
            { installmentNumber: 4, installmentsCovered: 3, isFullPayoff: true, amount: 1450000 },
        ],
    },
    today
);
assert.equal(
    paidOffWithPrepaid.paidAmount,
    2 * 500000 + 500000 + 1450000,
    "Full payoff with prepaid months should not double-count covered installments"
);
assert.equal(paidOffWithPrepaid.remainingAmount, 0);
assert.equal(paidOffWithPrepaid.remainingInstallments, 0);
assert.equal(paidOffWithPrepaid.progressPercentage, 100);

console.log("✅ All creditHelpers unit tests passed!");
