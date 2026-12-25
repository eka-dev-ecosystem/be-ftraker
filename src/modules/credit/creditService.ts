import { Request, Response } from "express";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import CreditModel from "./creditModel";
import TransactionModel from "../transaction/transactionModel";
import CategoryModel from "../category/categoryModel";
import UserModel from "../user/userModel";
import Config from "../../config";
import { defaultCategories } from "../category/categoryService";
import {
    cancelCreditReminders,
    scheduleCreditReminders,
} from "../notification/asynqScheduler";
import { sendCreditReminderPush } from "../notification/fcmService";
import { sendCreditReminderEmail } from "../notification/resendService";
import {
    createCreditBodySchema,
    getCreditsQuerySchema,
    payCreditBodySchema,
    updateCreditBodySchema,
} from "./creditSchema";
import {
    advanceDueDateByMonths,
    buildCreditSummary,
    enrichCreditWithReminder,
    getTodayCalendarUtc,
    parseCalendarDate,
} from "./creditHelpers";
import { resolveUserTimezone } from "../../utils/timezone";
import { formatErrorValidation, validate } from "../../utils/validation";
import { ErrorResponse, SuccessResponse } from "../../utils/response";
import logger from "../../utils/logger";

class CreditService {
    private static async resolveExpenseCategoryId(
        userId: string,
        rawCategory: string | null | undefined,
        fallbackCategoryId: any,
        session?: mongoose.ClientSession
    ): Promise<any> {
        if (rawCategory) {
            if (mongoose.isValidObjectId(rawCategory)) {
                return new mongoose.Types.ObjectId(rawCategory);
            }
            const catName = String(rawCategory).trim();
            if (catName) {
                const escaped = catName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                let foundCat = await CategoryModel.findOne({
                    user: userId,
                    name: { $regex: new RegExp(`^${escaped}$`, "i") },
                }).session(session || null);
                if (!foundCat) {
                    const defaultCat = defaultCategories.find(
                        (c) => c.name.toLowerCase() === catName.toLowerCase()
                    );
                    const created = await CategoryModel.create(
                        [
                            {
                                user: userId,
                                name: defaultCat?.name || catName,
                                type: defaultCat?.type || "expense",
                                color: defaultCat?.color || "#F59E0B",
                                icon: defaultCat?.icon || "receipt_long",
                            },
                        ],
                        session ? { session } : undefined
                    );
                    foundCat = created[0];
                }
                return foundCat?._id || null;
            }
        }

        if (fallbackCategoryId) {
            return fallbackCategoryId;
        }

        const defaultName = "Tagihan & Utilitas";
        let foundCat = await CategoryModel.findOne({
            user: userId,
            name: { $regex: /^Tagihan & Utilitas$/i },
        }).session(session || null);

        if (!foundCat) {
            const defaultCat = defaultCategories.find((c) => c.name === defaultName);
            const created = await CategoryModel.create(
                [
                    {
                        user: userId,
                        name: defaultCat?.name || defaultName,
                        type: "expense",
                        color: defaultCat?.color || "#F59E0B",
                        icon: defaultCat?.icon || "receipt_long",
                    },
                ],
                session ? { session } : undefined
            );
            foundCat = created[0];
        }

        return foundCat?._id || null;
    }

    private static buildTransactionDate(paidAtInput: string | undefined, timezone: string): Date {
        const now = new Date();
        const userZonedNow = toZonedTime(now, timezone);

        if (paidAtInput) {
            const matchYmd = String(paidAtInput).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
            if (matchYmd) {
                const year = parseInt(matchYmd[1], 10);
                const month = parseInt(matchYmd[2], 10) - 1;
                const day = parseInt(matchYmd[3], 10);
                const constructedZoned = new Date(
                    year,
                    month,
                    day,
                    userZonedNow.getHours(),
                    userZonedNow.getMinutes(),
                    userZonedNow.getSeconds()
                );
                return fromZonedTime(constructedZoned, timezone);
            }
            const parsed = new Date(paidAtInput);
            if (!isNaN(parsed.getTime())) {
                return parsed;
            }
        }

        return now;
    }

    static async getCredits(req: Request, res: Response) {
        try {
            validate(req.query, getCreditsQuerySchema);
            const user = req.user!;
            const timezone = await resolveUserTimezone(req, user.id_user);
            const todayUtc = getTodayCalendarUtc(timezone);

            const { status = "active", search = "", sort = "due_soonest" } = req.query as any;

            const allRawCredits = await CreditModel.find({ user: user.id_user })
                .populate("category")
                .lean();

            const summary = buildCreditSummary(allRawCredits, timezone);
            let items = allRawCredits.map((c) => enrichCreditWithReminder(c, todayUtc));

            // Status filter
            if (status === "active") {
                items = items.filter((c) => c.status === "active");
            } else if (status === "urgent") {
                items = items.filter(
                    (c) =>
                        c.status === "active" &&
                        ["overdue", "due_today", "due_soon"].includes(c.reminderStatus)
                );
            } else if (status === "completed") {
                items = items.filter((c) => c.status === "completed");
            } else if (status === "cancelled") {
                items = items.filter((c) => c.status === "cancelled");
            }

            // Search filter
            const trimmedSearch = String(search || "").trim().toLowerCase();
            if (trimmedSearch) {
                items = items.filter(
                    (c) =>
                        String(c.title || "").toLowerCase().includes(trimmedSearch) ||
                        String(c.provider || "").toLowerCase().includes(trimmedSearch)
                );
            }

            // Sorting
            if (sort === "newest") {
                items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
            } else if (sort === "highest_remaining") {
                items.sort((a, b) => b.remainingAmount - a.remainingAmount);
            } else {
                // due_soonest: active credits sorted by earliest nextDueDate, non-active last
                items.sort((a, b) => {
                    const aActive = a.status === "active" ? 0 : 1;
                    const bActive = b.status === "active" ? 0 : 1;
                    if (aActive !== bActive) return aActive - bActive;
                    const aTime = a.nextDueDate ? parseCalendarDate(a.nextDueDate).getTime() : Number.MAX_SAFE_INTEGER;
                    const bTime = b.nextDueDate ? parseCalendarDate(b.nextDueDate).getTime() : Number.MAX_SAFE_INTEGER;
                    return aTime - bTime;
                });
            }

            return res.status(200).json(
                SuccessResponse({ items, summary }, "Credits retrieved successfully", 200)
            );
        } catch (error) {
            logger.error(error);
            if (error instanceof ZodError) {
                return res.status(400).json(ErrorResponse("Validation error", formatErrorValidation(error), 400));
            }
            return res.status(500).json(ErrorResponse("Internal server error", (error as Error).message, 500));
        }
    }

    static async getCreditReminders(req: Request, res: Response) {
        try {
            const user = req.user!;
            const timezone = await resolveUserTimezone(req, user.id_user);
            const activeCredits = await CreditModel.find({
                user: user.id_user,
                status: "active",
            })
                .populate("category")
                .lean();

            const summary = buildCreditSummary(activeCredits, timezone);
            return res.status(200).json(
                SuccessResponse(summary, "Credit reminders retrieved successfully", 200)
            );
        } catch (error) {
            logger.error(error);
            return res.status(500).json(ErrorResponse("Internal server error", (error as Error).message, 500));
        }
    }

    static async getCreditById(req: Request, res: Response) {
        try {
            const user = req.user!;
            const { creditId } = req.params;
            if (!mongoose.isValidObjectId(creditId)) {
                return res.status(400).json(ErrorResponse("Validation error", "Invalid credit ID", 400));
            }

            const timezone = await resolveUserTimezone(req, user.id_user);
            const todayUtc = getTodayCalendarUtc(timezone);

            const credit = await CreditModel.findOne({ _id: creditId, user: user.id_user })
                .populate("category")
                .populate("payments.transactionId", "description amount date type")
                .populate("payments.linkedIncomeId", "description amount date type")
                .lean();

            if (!credit) {
                return res.status(404).json(ErrorResponse("Not Found", "Credit not found", 404));
            }

            return res.status(200).json(
                SuccessResponse(enrichCreditWithReminder(credit, todayUtc), "Credit retrieved successfully", 200)
            );
        } catch (error) {
            logger.error(error);
            return res.status(500).json(ErrorResponse("Internal server error", (error as Error).message, 500));
        }
    }

    static async createCredit(req: Request, res: Response, session: mongoose.ClientSession) {
        validate(req.body, createCreditBodySchema);
        const user = req.user!;
        const timezone = await resolveUserTimezone(req, user.id_user);
        const todayUtc = getTodayCalendarUtc(timezone);

        const {
            title,
            provider = "",
            installmentAmount,
            totalInstallments,
            paidInstallments = 0,
            startDate,
            nextDueDate,
            dueDay,
            reminderDaysBefore = 3,
            category,
            notes = "",
        } = req.body;

        const baseDateInput = nextDueDate || startDate;
        const resolvedStartDate = parseCalendarDate(baseDateInput, timezone);
        const resolvedDueDay = dueDay ?? resolvedStartDate.getUTCDate();
        const totalAmount = installmentAmount * totalInstallments;
        const validCategoryId = await CreditService.resolveExpenseCategoryId(
            user.id_user,
            category,
            null,
            session
        );

        const credit = new CreditModel({
            user: user.id_user,
            title,
            provider,
            installmentAmount,
            totalInstallments,
            totalAmount,
            paidInstallments,
            dueDay: resolvedDueDay,
            startDate: resolvedStartDate,
            nextDueDate: resolvedStartDate,
            reminderDaysBefore,
            category: validCategoryId,
            status: "active",
            notes,
            payments: [],
        });

        await credit.save({ session });
        await credit.populate("category");

        const creditSnapshot = {
            _id: String(credit._id),
            status: credit.status,
            nextDueDate: credit.nextDueDate ? new Date(credit.nextDueDate) : null,
            reminderDaysBefore: credit.reminderDaysBefore,
        };
        res.once("finish", () => {
            if (res.statusCode < 400) {
                void scheduleCreditReminders(creditSnapshot, timezone);
            }
        });

        return res.status(201).json(
            SuccessResponse(
                enrichCreditWithReminder(credit, todayUtc),
                "Credit created successfully",
                201
            )
        );
    }

    static async updateCredit(req: Request, res: Response, session: mongoose.ClientSession) {
        const { creditId } = req.params;
        if (!mongoose.isValidObjectId(creditId)) {
            return res.status(400).json(ErrorResponse("Validation error", "Invalid credit ID", 400));
        }

        validate(req.body, updateCreditBodySchema);
        const user = req.user!;
        const timezone = await resolveUserTimezone(req, user.id_user);
        const todayUtc = getTodayCalendarUtc(timezone);

        const credit = await CreditModel.findOne({ _id: creditId, user: user.id_user }).session(session);
        if (!credit) {
            return res.status(404).json(ErrorResponse("Not Found", "Credit not found", 404));
        }

        const {
            title,
            provider,
            installmentAmount,
            totalInstallments,
            dueDay,
            startDate,
            nextDueDate,
            reminderDaysBefore,
            category,
            status,
            notes,
        } = req.body;

        if (totalInstallments !== undefined && totalInstallments < credit.paidInstallments) {
            return res.status(400).json(
                ErrorResponse(
                    "Validation error",
                    `Total duration cannot be less than already paid months (${credit.paidInstallments})`,
                    400
                )
            );
        }

        if (title !== undefined) credit.title = title;
        if (provider !== undefined) credit.provider = provider;
        if (installmentAmount !== undefined) credit.installmentAmount = installmentAmount;
        if (totalInstallments !== undefined) credit.totalInstallments = totalInstallments;
        if (reminderDaysBefore !== undefined) credit.reminderDaysBefore = reminderDaysBefore;
        if (notes !== undefined) credit.notes = notes;
        if (startDate !== undefined) credit.startDate = parseCalendarDate(startDate, timezone);
        if (dueDay !== undefined) credit.dueDay = dueDay;

        if (nextDueDate !== undefined) {
            credit.nextDueDate = nextDueDate ? parseCalendarDate(nextDueDate, timezone) : null;
            if (nextDueDate && dueDay === undefined && credit.nextDueDate) {
                credit.dueDay = credit.nextDueDate.getUTCDate();
            }
        }

        if (category !== undefined) {
            credit.category = await CreditService.resolveExpenseCategoryId(
                user.id_user,
                category,
                null,
                session
            );
        }

        credit.totalAmount = credit.installmentAmount * credit.totalInstallments;

        if (status !== undefined) {
            credit.status = status;
        }

        if (credit.paidInstallments >= credit.totalInstallments) {
            credit.status = "completed";
            credit.nextDueDate = null;
        } else if (credit.status === "active" && !credit.nextDueDate) {
            credit.nextDueDate = parseCalendarDate(credit.startDate, timezone);
        } else if (credit.status === "cancelled") {
            credit.nextDueDate = null;
        }

        await credit.save({ session });
        await credit.populate("category");

        const updatedSnapshot = {
            _id: String(credit._id),
            status: credit.status,
            nextDueDate: credit.nextDueDate ? new Date(credit.nextDueDate) : null,
            reminderDaysBefore: credit.reminderDaysBefore,
        };
        res.once("finish", () => {
            if (res.statusCode < 400) {
                if (updatedSnapshot.status === "active") {
                    void scheduleCreditReminders(updatedSnapshot, timezone);
                } else {
                    void cancelCreditReminders(updatedSnapshot._id);
                }
            }
        });

        return res.status(200).json(
            SuccessResponse(
                enrichCreditWithReminder(credit, todayUtc),
                "Credit updated successfully",
                200
            )
        );
    }

    static async deleteCredit(req: Request, res: Response, session: mongoose.ClientSession) {
        const { creditId } = req.params;
        if (!mongoose.isValidObjectId(creditId)) {
            return res.status(400).json(ErrorResponse("Validation error", "Invalid credit ID", 400));
        }

        const user = req.user!;
        const credit = await CreditModel.findOneAndDelete(
            { _id: creditId, user: user.id_user },
            { session }
        );

        if (!credit) {
            return res.status(404).json(ErrorResponse("Not Found", "Credit not found", 404));
        }

        // Preserve past expense history, just clear the reference to the deleted credit
        await TransactionModel.updateMany(
            { creditId: credit._id, user: user.id_user },
            { $unset: { creditId: "" } },
            { session }
        );

        const deletedId = String(credit._id);
        res.once("finish", () => {
            if (res.statusCode < 400) {
                void cancelCreditReminders(deletedId);
            }
        });

        return res.status(200).json(SuccessResponse(null, "Credit deleted successfully", 200));
    }

    static async payInstallment(req: Request, res: Response, session: mongoose.ClientSession) {
        const { creditId } = req.params;
        if (!mongoose.isValidObjectId(creditId)) {
            return res.status(400).json(ErrorResponse("Validation error", "Invalid credit ID", 400));
        }

        if (!req.body.linkedIncomeId && req.body.linked_income_id) {
            req.body.linkedIncomeId = req.body.linked_income_id;
        }
        if (typeof req.body.linkedIncomeId === "string") {
            const trimmed = req.body.linkedIncomeId.trim();
            req.body.linkedIncomeId = trimmed.length > 0 ? trimmed : null;
        }
        validate(req.body, payCreditBodySchema);

        const user = req.user!;
        const timezone = await resolveUserTimezone(req, user.id_user);
        const todayUtc = getTodayCalendarUtc(timezone);

        const credit = await CreditModel.findOne({ _id: creditId, user: user.id_user }).session(session);
        if (!credit) {
            return res.status(404).json(ErrorResponse("Not Found", "Credit not found", 404));
        }
        if (credit.status !== "active" || credit.paidInstallments >= credit.totalInstallments) {
            return res.status(400).json(
                ErrorResponse("Validation error", "This credit is already completed or cancelled", 400)
            );
        }

        const { amount, paidAt, linkedIncomeId, category, note = "" } = req.body;
        const payOff = Boolean(req.body.payOff);
        const remainingInstallments = Math.max(1, credit.totalInstallments - credit.paidInstallments);
        const installmentsCovered = payOff ? remainingInstallments : 1;
        const defaultAmount = payOff
            ? remainingInstallments * credit.installmentAmount
            : credit.installmentAmount;
        const payAmount = payOff ? (amount ?? defaultAmount) : credit.installmentAmount;
        const txDate = CreditService.buildTransactionDate(paidAt, timezone);

        let validLinkedIncomeId: any = null;
        if (linkedIncomeId) {
            const parentIncome = await TransactionModel.findOne({
                _id: linkedIncomeId,
                user: user.id_user,
                type: { $regex: /^income$/i },
            }).session(session);
            if (!parentIncome) {
                return res.status(400).json(
                    ErrorResponse(
                        "Validation error",
                        "The specified linked income does not exist or is not an Income transaction",
                        400
                    )
                );
            }
            validLinkedIncomeId = parentIncome._id;
        }

        const validCategoryId = await CreditService.resolveExpenseCategoryId(
            user.id_user,
            category,
            credit.category,
            session
        );

        const startInstallmentNum = credit.paidInstallments + 1;
        const endInstallmentNum = credit.paidInstallments + installmentsCovered;
        const description = payOff
            ? credit.totalInstallments === 1
                ? `${credit.title} (Full Payoff)`
                : installmentsCovered > 1
                    ? `${credit.title} (Full Payoff ${startInstallmentNum}-${endInstallmentNum}/${credit.totalInstallments})`
                    : `${credit.title} (Full Payoff ${endInstallmentNum}/${credit.totalInstallments})`
            : credit.totalInstallments === 1
                ? `${credit.title} (Credit Payment)`
                : `${credit.title} (Installment ${startInstallmentNum}/${credit.totalInstallments})`;

        const transaction = new TransactionModel({
            user: user.id_user,
            amount: payAmount,
            type: "Expense",
            description,
            category: validCategoryId,
            linkedIncomeId: validLinkedIncomeId,
            creditId: credit._id,
            date: txDate,
        });

        await transaction.save({ session });
        await transaction.populate("category");
        if (validLinkedIncomeId) {
            await transaction.populate("linkedIncomeId", "description amount date type");
        }

        const previousDueDate = credit.nextDueDate ? new Date(credit.nextDueDate) : new Date(credit.startDate);

        credit.payments.push({
            installmentNumber: startInstallmentNum,
            installmentsCovered,
            isFullPayoff: payOff,
            amount: payAmount,
            paidAt: txDate,
            previousDueDate,
            transactionId: transaction._id as any,
            linkedIncomeId: validLinkedIncomeId,
            note,
        });

        credit.paidInstallments = endInstallmentNum;
        if (credit.paidInstallments >= credit.totalInstallments) {
            credit.status = "completed";
            credit.nextDueDate = null;
        } else {
            credit.nextDueDate = advanceDueDateByMonths(previousDueDate, credit.dueDay, installmentsCovered);
        }

        await credit.save({ session });
        await credit.populate("category");

        const paidSnapshot = {
            _id: String(credit._id),
            status: credit.status,
            nextDueDate: credit.nextDueDate ? new Date(credit.nextDueDate) : null,
            reminderDaysBefore: credit.reminderDaysBefore,
        };
        res.once("finish", () => {
            if (res.statusCode < 400) {
                if (paidSnapshot.status === "active") {
                    void scheduleCreditReminders(paidSnapshot, timezone);
                } else {
                    void cancelCreditReminders(paidSnapshot._id);
                }
            }
        });

        const txObj = {
            ...transaction.toObject(),
            date: transaction.date || transaction.createdAt,
        };

        return res.status(200).json(
            SuccessResponse(
                {
                    credit: enrichCreditWithReminder(credit, todayUtc),
                    transaction: txObj,
                },
                payOff ? "Credit paid off successfully" : "Installment payment recorded successfully",
                200
            )
        );
    }

    static async undoLastPayment(req: Request, res: Response, session: mongoose.ClientSession) {
        const { creditId } = req.params;
        if (!mongoose.isValidObjectId(creditId)) {
            return res.status(400).json(ErrorResponse("Validation error", "Invalid credit ID", 400));
        }

        const user = req.user!;
        const timezone = await resolveUserTimezone(req, user.id_user);
        const todayUtc = getTodayCalendarUtc(timezone);

        const credit = await CreditModel.findOne({ _id: creditId, user: user.id_user }).session(session);
        if (!credit) {
            return res.status(404).json(ErrorResponse("Not Found", "Credit not found", 404));
        }

        if (!credit.payments || credit.payments.length === 0) {
            return res.status(400).json(
                ErrorResponse("Validation error", "No recorded payment available to undo", 400)
            );
        }

        const lastPayment = credit.payments.pop()!;

        if (lastPayment.transactionId) {
            await TransactionModel.findOneAndDelete(
                { _id: lastPayment.transactionId, user: user.id_user },
                { session }
            );
        }

        const revertedCount = Math.max(1, Number(lastPayment.installmentsCovered || 1));
        credit.paidInstallments = Math.max(0, credit.paidInstallments - revertedCount);
        credit.nextDueDate = lastPayment.previousDueDate
            ? new Date(lastPayment.previousDueDate)
            : new Date(credit.startDate);
        credit.status = "active";

        await credit.save({ session });
        await credit.populate("category");

        const undoneSnapshot = {
            _id: String(credit._id),
            status: credit.status,
            nextDueDate: credit.nextDueDate ? new Date(credit.nextDueDate) : null,
            reminderDaysBefore: credit.reminderDaysBefore,
        };
        res.once("finish", () => {
            if (res.statusCode < 400) {
                void scheduleCreditReminders(undoneSnapshot, timezone);
            }
        });

        return res.status(200).json(
            SuccessResponse(
                {
                    credit: enrichCreditWithReminder(credit, todayUtc),
                },
                "Last payment undone successfully",
                200
            )
        );
    }

    /**
     * Webhook endpoint invoked by external worker-asynq when a scheduled credit reminder fires.
     * Verifies X-Internal-Token / X-Webhook-Secret strictly.
     */
    static async triggerCreditReminder(req: Request, res: Response) {
        try {
            const authHeader = String(req.headers["authorization"] || "");
            const incomingSecret =
                String(req.headers["x-internal-token"] || "") ||
                String(req.headers["x-webhook-secret"] || "") ||
                String(req.headers["x-reminder-secret"] || "") ||
                (authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader);

            if (
                !Config.REMINDER_WEBHOOK_SECRET ||
                !incomingSecret ||
                incomingSecret !== Config.REMINDER_WEBHOOK_SECRET
            ) {
                return res.status(401).json(
                    ErrorResponse("Unauthorized", "Missing or invalid reminder webhook secret", 401)
                );
            }

            const creditId = String(req.body?.credit_id || req.body?.id || req.query?.credit_id || "").trim();
            const stageRaw = String(req.body?.stage || req.query?.stage || "due_today").trim();
            const stage: "due_soon" | "due_today" = stageRaw === "due_soon" ? "due_soon" : "due_today";
            const expectedDueDate = String(req.body?.due_date || "").trim();

            if (!creditId || !mongoose.isValidObjectId(creditId)) {
                return res.status(400).json(ErrorResponse("Validation error", "Valid credit_id is required", 400));
            }

            const credit = await CreditModel.findById(creditId).lean();
            if (!credit || credit.status !== "active" || !credit.nextDueDate) {
                return res.status(200).json(
                    SuccessResponse({ skipped: true, reason: "Credit is not active" }, "Reminder skipped", 200)
                );
            }

            const actualDueYmd = new Date(credit.nextDueDate).toISOString().slice(0, 10);
            if (expectedDueDate && expectedDueDate !== actualDueYmd) {
                return res.status(200).json(
                    SuccessResponse(
                        { skipped: true, reason: "Due date has already advanced" },
                        "Stale reminder skipped",
                        200
                    )
                );
            }

            const user = await UserModel.findById(credit.user).lean();
            if (!user) {
                return res.status(200).json(
                    SuccessResponse({ skipped: true, reason: "User not found" }, "Reminder skipped", 200)
                );
            }

            const formattedAmount = new Intl.NumberFormat("id-ID", {
                style: "currency",
                currency: "IDR",
                maximumFractionDigits: 0,
            }).format(credit.installmentAmount || 0);

            const dueDateLabel = new Date(`${actualDueYmd}T00:00:00.000Z`).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
                timeZone: "UTC",
            });

            const installmentLabel =
                credit.totalInstallments > 1
                    ? `Installment ${credit.paidInstallments + 1}/${credit.totalInstallments}`
                    : "Single bill";

            const title =
                stage === "due_today"
                    ? `Credit Due Today: ${credit.title}`
                    : `Upcoming Credit: ${credit.title}`;
            const body =
                stage === "due_today"
                    ? `${formattedAmount} due today (${installmentLabel}). Tap to mark as paid.`
                    : `${formattedAmount} due on ${dueDateLabel} (${installmentLabel}).`;

            const tokens = Array.isArray(user.deviceTokens)
                ? user.deviceTokens.map((dt: any) => dt?.token).filter(Boolean)
                : [];

            const fcmResult = await sendCreditReminderPush({
                tokens,
                title,
                body,
                data: {
                    type: "credit_reminder",
                    credit_id: String(credit._id),
                    stage,
                    route: "/credits",
                },
            });

            if (fcmResult.invalidTokens.length > 0) {
                await UserModel.updateOne(
                    { _id: user._id },
                    { $pull: { deviceTokens: { token: { $in: fcmResult.invalidTokens } } } }
                );
            }

            const emailResult = user.email
                ? await sendCreditReminderEmail({
                      to: user.email,
                      userName: user.name,
                      creditTitle: credit.title,
                      provider: credit.provider,
                      installmentAmount: credit.installmentAmount,
                      dueDateLabel,
                      stage,
                      paidInstallments: credit.paidInstallments,
                      totalInstallments: credit.totalInstallments,
                  })
                : { skipped: true };

            return res.status(200).json(
                SuccessResponse(
                    { fcm: fcmResult, email: emailResult },
                    "Credit reminder processed successfully",
                    200
                )
            );
        } catch (error) {
            logger.error(`[CreditReminder] Trigger error: ${(error as Error).message}`);
            return res.status(500).json(ErrorResponse("Internal server error", (error as Error).message, 500));
        }
    }

    /**
     * Authenticated test endpoint so the user can verify FCM Push + Resend Email immediately.
     */
    static async sendTestReminder(req: Request, res: Response) {
        try {
            const userPayload = req.user!;
            const user = await UserModel.findById(userPayload.id_user).lean();
            if (!user) {
                return res.status(404).json(ErrorResponse("Not Found", "User not found", 404));
            }

            const tokens = Array.isArray(user.deviceTokens)
                ? user.deviceTokens.map((dt: any) => dt?.token).filter(Boolean)
                : [];

            const fcmResult = await sendCreditReminderPush({
                tokens,
                title: "FTraker Test Reminder",
                body: "Push notifications are active for your credit & installment reminders.",
                data: {
                    type: "credit_reminder",
                    stage: "test",
                    route: "/credits",
                },
            });

            if (fcmResult.invalidTokens.length > 0) {
                await UserModel.updateOne(
                    { _id: user._id },
                    { $pull: { deviceTokens: { token: { $in: fcmResult.invalidTokens } } } }
                );
            }

            const emailResult = user.email
                ? await sendCreditReminderEmail({
                      to: user.email,
                      userName: user.name,
                      creditTitle: "Test Credit Plan",
                      provider: "FTraker",
                      installmentAmount: 500000,
                      dueDateLabel: "Today",
                      stage: "test",
                      paidInstallments: 0,
                      totalInstallments: 3,
                  })
                : { skipped: true };

            return res.status(200).json(
                SuccessResponse(
                    { fcm: fcmResult, email: emailResult, registeredTokens: tokens.length },
                    "Test reminder dispatched",
                    200
                )
            );
        } catch (error) {
            logger.error(`[CreditReminder] Test error: ${(error as Error).message}`);
            return res.status(500).json(ErrorResponse("Internal server error", (error as Error).message, 500));
        }
    }
}

export default CreditService;
