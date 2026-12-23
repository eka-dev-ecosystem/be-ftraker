import { Schema, model, Document } from "mongoose";
import "../category/categoryModel";

export interface CreditPaymentRecord {
    installmentNumber: number;
    installmentsCovered?: number;
    isFullPayoff?: boolean;
    amount: number;
    paidAt: Date;
    previousDueDate?: Date | null;
    transactionId?: Schema.Types.ObjectId | null;
    linkedIncomeId?: Schema.Types.ObjectId | null;
    note?: string;
}

export interface Credit extends Document {
    user: Schema.Types.ObjectId;
    title: string;
    provider?: string;
    installmentAmount: number;
    totalInstallments: number;
    totalAmount: number;
    paidInstallments: number;
    dueDay: number;
    startDate: Date;
    nextDueDate?: Date | null;
    reminderDaysBefore: number;
    category?: Schema.Types.ObjectId | null;
    status: "active" | "completed" | "cancelled";
    notes?: string;
    payments: CreditPaymentRecord[];
    createdAt: Date;
    updatedAt: Date;
}

const creditPaymentSchema = new Schema<CreditPaymentRecord>(
    {
        installmentNumber: { type: Number, required: true, min: 1 },
        installmentsCovered: { type: Number, default: 1, min: 1 },
        isFullPayoff: { type: Boolean, default: false },
        amount: { type: Number, required: true, min: 1 },
        paidAt: { type: Date, required: true },
        previousDueDate: { type: Date, default: null },
        transactionId: { type: Schema.ObjectId, ref: "Transaction", default: null },
        linkedIncomeId: { type: Schema.ObjectId, ref: "Transaction", default: null },
        note: { type: String, default: "" },
    },
    { _id: false }
);

const creditSchema = new Schema<Credit>(
    {
        user: { type: Schema.ObjectId, ref: "User", required: true },
        title: { type: String, required: true, trim: true },
        provider: { type: String, trim: true, default: "" },
        installmentAmount: { type: Number, required: true, min: 1 },
        totalInstallments: { type: Number, required: true, min: 1, max: 360 },
        totalAmount: { type: Number, required: true, min: 1 },
        paidInstallments: { type: Number, required: true, default: 0, min: 0 },
        dueDay: { type: Number, required: true, min: 1, max: 31 },
        startDate: { type: Date, required: true },
        nextDueDate: { type: Date, default: null },
        reminderDaysBefore: { type: Number, required: true, default: 3, min: 0, max: 30 },
        category: { type: Schema.ObjectId, ref: "Category", default: null },
        status: {
            type: String,
            enum: ["active", "completed", "cancelled"],
            default: "active",
            required: true,
        },
        notes: { type: String, default: "" },
        payments: { type: [creditPaymentSchema], default: [] },
    },
    { timestamps: true }
);

creditSchema.index({ user: 1, status: 1, nextDueDate: 1 });

export default model<Credit>("Credit", creditSchema);
