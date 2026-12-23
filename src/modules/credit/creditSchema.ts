import zod from "zod";

const isValidDateString = (d?: string) => {
    if (!d) return true;
    const parsed = new Date(d);
    return !isNaN(parsed.getTime());
};

export const createCreditBodySchema = zod.object({
    title: zod.string().trim().min(1, "Title is required").max(120, "Title is too long"),
    provider: zod.string().trim().max(80, "Provider is too long").optional().default(""),
    installmentAmount: zod.number().min(1, "Monthly payment must be a positive number"),
    totalInstallments: zod
        .number()
        .int("Duration must be a whole number of months")
        .min(1, "Duration must be at least 1 month")
        .max(360, "Duration cannot exceed 360 months"),
    paidInstallments: zod
        .number()
        .int("Paid months must be a whole number")
        .min(0, "Paid months cannot be negative")
        .optional()
        .default(0),
    startDate: zod.string().optional().refine(isValidDateString, {
        message: "Invalid start date format",
    }),
    nextDueDate: zod.string().optional().refine(isValidDateString, {
        message: "Invalid due date format",
    }),
    dueDay: zod
        .number()
        .int("Due day must be an integer")
        .min(1, "Due day must be between 1 and 31")
        .max(31, "Due day must be between 1 and 31")
        .optional(),
    reminderDaysBefore: zod
        .number()
        .int("Reminder days must be a whole number")
        .min(0, "Reminder days cannot be negative")
        .max(30, "Reminder days cannot exceed 30")
        .optional()
        .default(3),
    category: zod.string().optional().nullable(),
    notes: zod.string().max(500, "Notes are too long").optional().default(""),
}).refine(
    (data) => (data.paidInstallments ?? 0) < data.totalInstallments,
    {
        message: "Already paid months must be less than total duration",
        path: ["paidInstallments"],
    }
);

export const updateCreditBodySchema = zod.object({
    title: zod.string().trim().min(1, "Title is required").max(120, "Title is too long").optional(),
    provider: zod.string().trim().max(80, "Provider is too long").optional(),
    installmentAmount: zod.number().min(1, "Monthly payment must be a positive number").optional(),
    totalInstallments: zod
        .number()
        .int("Duration must be a whole number of months")
        .min(1, "Duration must be at least 1 month")
        .max(360, "Duration cannot exceed 360 months")
        .optional(),
    dueDay: zod
        .number()
        .int("Due day must be an integer")
        .min(1, "Due day must be between 1 and 31")
        .max(31, "Due day must be between 1 and 31")
        .optional(),
    startDate: zod.string().optional().refine(isValidDateString, {
        message: "Invalid start date format",
    }),
    nextDueDate: zod.string().optional().nullable().refine((d) => isValidDateString(d || undefined), {
        message: "Invalid due date format",
    }),
    reminderDaysBefore: zod
        .number()
        .int("Reminder days must be a whole number")
        .min(0, "Reminder days cannot be negative")
        .max(30, "Reminder days cannot exceed 30")
        .optional(),
    category: zod.string().optional().nullable(),
    status: zod.enum(["active", "completed", "cancelled"]).optional(),
    notes: zod.string().max(500, "Notes are too long").optional(),
});

export const getCreditsQuerySchema = zod.object({
    status: zod.enum(["active", "urgent", "completed", "cancelled", "all"]).optional(),
    search: zod.string().optional(),
    sort: zod.enum(["due_soonest", "newest", "highest_remaining"]).optional(),
    timezone: zod.string().optional(),
});

export const payCreditBodySchema = zod.object({
    amount: zod.number().min(1, "Payment amount must be a positive number").optional(),
    paidAt: zod.string().optional().refine(isValidDateString, {
        message: "Invalid payment date format",
    }),
    linkedIncomeId: zod
        .string()
        .optional()
        .nullable()
        .refine(
            (val) => !val || val.trim() === "" || /^[0-9a-f]{24}$/i.test(val.trim()),
            { message: "Invalid linked income ID" }
        ),
    category: zod.string().optional().nullable(),
    note: zod.string().max(300, "Note is too long").optional().default(""),
    payOff: zod.boolean().optional().default(false),
});
