import "dotenv/config";
import mongoose from "mongoose";
import UserModel from "../modules/user/userModel";
import CategoryModel from "../modules/category/categoryModel";
import { defaultCategories } from "../modules/category/categoryService";
import TransactionModel from "../modules/transaction/transactionModel";
import CreditModel from "../modules/credit/creditModel";
import TokenModel from "../modules/token/tokenModel";
import { comparePassword, encryptPassword } from "../utils/bcrypt";
import { advanceDueDateByMonths, getTodayCalendarUtc } from "../modules/credit/creditHelpers";

const DEFAULT_QA_EMAIL = "qa.ftracker@example.com";
const DEFAULT_QA_PASSWORD = "QaFtracker2026!";
const DEFAULT_QA_NAME = "QA Tester F-Tracker";
const DEFAULT_QA_TIMEZONE = "Asia/Jakarta";

function addDaysUtc(base: Date, days: number): Date {
    const dt = new Date(base.getTime());
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt;
}

async function clearUserData(userId: mongoose.Types.ObjectId) {
    await Promise.all([
        CreditModel.deleteMany({ user: userId }),
        TransactionModel.deleteMany({ user: userId }),
        CategoryModel.deleteMany({ user: userId }),
        TokenModel.deleteMany({ id_user: userId }),
    ]);
}

async function main() {
    const mongoUrl = (process.env.MONGO_DB_URL || "").trim();
    if (!mongoUrl) {
        console.error("ERROR: MONGO_DB_URL environment variable is required.");
        process.exit(1);
    }

    const isCleanup = process.argv.includes("--cleanup");
    const qaEmail = (process.env.QA_SEED_EMAIL || DEFAULT_QA_EMAIL).trim().toLowerCase();
    const qaPassword = process.env.QA_SEED_PASSWORD || DEFAULT_QA_PASSWORD;
    const qaName = (process.env.QA_SEED_NAME || DEFAULT_QA_NAME).trim();
    const qaTimezone = (process.env.QA_SEED_TIMEZONE || DEFAULT_QA_TIMEZONE).trim();

    await mongoose.connect(mongoUrl);

    try {
        const existingUser = await UserModel.findOne({ email: qaEmail });

        if (isCleanup) {
            if (!existingUser) {
                console.log(`No QA user found for email "${qaEmail}". Nothing to clean up.`);
                return;
            }
            const userId = existingUser._id as mongoose.Types.ObjectId;
            await clearUserData(userId);
            await UserModel.deleteOne({ _id: userId });
            console.log(`Cleanup complete: deleted QA user "${qaEmail}" (${String(userId)}) and all owned records.`);
            return;
        }

        const hashedPassword = await encryptPassword(qaPassword);
        let qaUser = existingUser;

        if (qaUser) {
            await clearUserData(qaUser._id as mongoose.Types.ObjectId);
            qaUser.name = qaName;
            qaUser.password = hashedPassword;
            qaUser.timezone = qaTimezone;
            qaUser.chatbot_enabled = false;
            qaUser.token = [];
            await qaUser.save();
        } else {
            qaUser = await UserModel.create({
                name: qaName,
                email: qaEmail,
                password: hashedPassword,
                timezone: qaTimezone,
                chatbot_enabled: false,
                token: [],
                deviceTokens: [],
            });
        }

        const userId = qaUser._id as mongoose.Types.ObjectId;
        const passwordVerified = await comparePassword(qaPassword, qaUser.password || "");
        if (!passwordVerified) {
            throw new Error("QA password hash verification failed.");
        }

        // 1. Seed 7 default categories
        const categoryDocs = await CategoryModel.insertMany(
            defaultCategories.map((cat) => ({
                ...cat,
                user: userId,
            }))
        );
        const catByName = new Map<string, mongoose.Types.ObjectId>();
        for (const doc of categoryDocs) {
            catByName.set(doc.name, doc._id as mongoose.Types.ObjectId);
        }

        const billCatId = catByName.get("Tagihan & Utilitas")!;
        const foodCatId = catByName.get("Makanan & Minuman")!;
        const transportCatId = catByName.get("Transportasi")!;
        const shoppingCatId = catByName.get("Belanja")!;
        const salaryCatId = catByName.get("Gaji & Pendapatan")!;
        const investCatId = catByName.get("Investasi & Tabungan")!;
        const bonusCatId = catByName.get("Bonus & Lain-lain")!;

        const todayUtc = getTodayCalendarUtc(qaTimezone);

        // 2. Seed 12 Income transactions (for Linked Income search & pagination > 10)
        const incomeSpecs = [
            { description: "Gaji Bulanan Desember", amount: 12000000, category: salaryCatId, daysAgo: 2 },
            { description: "Bonus Project Q4", amount: 3500000, category: bonusCatId, daysAgo: 4 },
            { description: "Freelance UI Design", amount: 2500000, category: bonusCatId, daysAgo: 6 },
            { description: "Dividen Reksadana", amount: 850000, category: investCatId, daysAgo: 8 },
            { description: "Cashback Kartu Kredit", amount: 250000, category: bonusCatId, daysAgo: 10 },
            { description: "Jual Gadget Bekas", amount: 1400000, category: bonusCatId, daysAgo: 12 },
            { description: "Refund Tiket", amount: 650000, category: bonusCatId, daysAgo: 15 },
            { description: "Komisi Afiliasi", amount: 420000, category: bonusCatId, daysAgo: 18 },
            { description: "Gaji Bulanan November", amount: 11500000, category: salaryCatId, daysAgo: 30 },
            { description: "Tunjangan Transport", amount: 900000, category: salaryCatId, daysAgo: 32 },
            { description: "Tunjangan Makan", amount: 750000, category: salaryCatId, daysAgo: 34 },
            { description: "Pendapatan Sampingan", amount: 600000, category: bonusCatId, daysAgo: 38 },
        ];

        const incomeDocs = await TransactionModel.insertMany(
            incomeSpecs.map((inc) => ({
                user: userId,
                type: "Income",
                description: inc.description,
                amount: inc.amount,
                category: inc.category,
                date: addDaysUtc(todayUtc, -inc.daysAgo),
            }))
        );
        const decemberSalaryId = incomeDocs[0]._id as mongoose.Types.ObjectId;

        // 3. Seed 4 standalone Expense transactions (2 linked, 2 unlinked)
        await TransactionModel.insertMany([
            {
                user: userId,
                type: "Expense",
                description: "Belanja Bulanan Supermarket",
                amount: 1250000,
                category: shoppingCatId,
                linkedIncomeId: decemberSalaryId,
                date: addDaysUtc(todayUtc, -1),
            },
            {
                user: userId,
                type: "Expense",
                description: "Makan Siang Tim",
                amount: 185000,
                category: foodCatId,
                linkedIncomeId: decemberSalaryId,
                date: addDaysUtc(todayUtc, -2),
            },
            {
                user: userId,
                type: "Expense",
                description: "Isi Bensin Motor",
                amount: 60000,
                category: transportCatId,
                date: addDaysUtc(todayUtc, -3),
            },
            {
                user: userId,
                type: "Expense",
                description: "Kopi & Snack",
                amount: 45000,
                category: foodCatId,
                date: addDaysUtc(todayUtc, -4),
            },
        ]);

        // 4. Seed 5 Credits covering all mid-flow states + backed payment Expense txs
        const createdCredits: Array<{ title: string; id: string; state: string }> = [];

        // Credit 1: Overdue single bill
        const overdueDueDate = addDaysUtc(todayUtc, -2);
        const c1 = await CreditModel.create({
            user: userId,
            title: "QA SPayLater Overdue",
            provider: "SPayLater",
            installmentAmount: 250000,
            totalInstallments: 1,
            totalAmount: 250000,
            paidInstallments: 0,
            dueDay: overdueDueDate.getUTCDate(),
            startDate: overdueDueDate,
            nextDueDate: overdueDueDate,
            reminderDaysBefore: 3,
            category: billCatId,
            status: "active",
            notes: "QA seed: single bill overdue 2 days",
            payments: [],
        });
        createdCredits.push({ title: c1.title, id: String(c1._id), state: "active/overdue (0/1)" });

        // Credit 2: Due soon multi-month (2/9 paid, 7 remaining -> good for Full Payoff & Undo Last)
        const c2NextDue = addDaysUtc(todayUtc, 2);
        const c2DueDay = c2NextDue.getUTCDate();
        const c2PrevDue1 = advanceDueDateByMonths(c2NextDue, c2DueDay, -2);
        const c2PrevDue2 = advanceDueDateByMonths(c2NextDue, c2DueDay, -1);
        const c2 = await CreditModel.create({
            user: userId,
            title: "QA Laptop Kantor",
            provider: "Kredivo",
            installmentAmount: 500000,
            totalInstallments: 9,
            totalAmount: 4500000,
            paidInstallments: 2,
            dueDay: c2DueDay,
            startDate: c2PrevDue1,
            nextDueDate: c2NextDue,
            reminderDaysBefore: 3,
            category: billCatId,
            status: "active",
            notes: "QA seed: 2/9 paid, 7 months remaining for Full Payoff test",
            payments: [],
        });
        const c2Tx1 = await TransactionModel.create({
            user: userId,
            type: "Expense",
            amount: 500000,
            description: "QA Laptop Kantor (Installment 1/9)",
            category: billCatId,
            linkedIncomeId: decemberSalaryId,
            creditId: c2._id,
            date: c2PrevDue1,
        });
        const c2Tx2 = await TransactionModel.create({
            user: userId,
            type: "Expense",
            amount: 500000,
            description: "QA Laptop Kantor (Installment 2/9)",
            category: billCatId,
            linkedIncomeId: decemberSalaryId,
            creditId: c2._id,
            date: c2PrevDue2,
        });
        c2.payments = [
            {
                installmentNumber: 1,
                installmentsCovered: 1,
                isFullPayoff: false,
                amount: 500000,
                paidAt: c2PrevDue1,
                previousDueDate: c2PrevDue1,
                transactionId: c2Tx1._id as any,
                linkedIncomeId: decemberSalaryId as any,
                note: "Cicilan bulan ke-1",
            },
            {
                installmentNumber: 2,
                installmentsCovered: 1,
                isFullPayoff: false,
                amount: 500000,
                paidAt: c2PrevDue2,
                previousDueDate: c2PrevDue2,
                transactionId: c2Tx2._id as any,
                linkedIncomeId: decemberSalaryId as any,
                note: "Cicilan bulan ke-2",
            },
        ];
        await c2.save();
        createdCredits.push({ title: c2.title, id: String(c2._id), state: "active/due_soon (2/9)" });

        // Credit 3: Due today, final installment (5/6 paid: 3 pre-paid + 2 logged -> 1 remaining)
        const c3NextDue = new Date(todayUtc.getTime());
        const c3DueDay = c3NextDue.getUTCDate();
        const c3Start = advanceDueDateByMonths(c3NextDue, c3DueDay, -5);
        const c3PrevDue4 = advanceDueDateByMonths(c3NextDue, c3DueDay, -2);
        const c3PrevDue5 = advanceDueDateByMonths(c3NextDue, c3DueDay, -1);
        const c3 = await CreditModel.create({
            user: userId,
            title: "QA Cicilan HP Final",
            provider: "BCA",
            installmentAmount: 750000,
            totalInstallments: 6,
            totalAmount: 4500000,
            paidInstallments: 5,
            dueDay: c3DueDay,
            startDate: c3Start,
            nextDueDate: c3NextDue,
            reminderDaysBefore: 3,
            category: billCatId,
            status: "active",
            notes: "QA seed: 1 month left (3 pre-paid + 2 logged) for Pay & Complete test",
            payments: [],
        });
        const c3Tx4 = await TransactionModel.create({
            user: userId,
            type: "Expense",
            amount: 750000,
            description: "QA Cicilan HP Final (Installment 4/6)",
            category: billCatId,
            creditId: c3._id,
            date: c3PrevDue4,
        });
        const c3Tx5 = await TransactionModel.create({
            user: userId,
            type: "Expense",
            amount: 750000,
            description: "QA Cicilan HP Final (Installment 5/6)",
            category: billCatId,
            creditId: c3._id,
            date: c3PrevDue5,
        });
        c3.payments = [
            {
                installmentNumber: 4,
                installmentsCovered: 1,
                isFullPayoff: false,
                amount: 750000,
                paidAt: c3PrevDue4,
                previousDueDate: c3PrevDue4,
                transactionId: c3Tx4._id as any,
                linkedIncomeId: null,
                note: "Cicilan bulan ke-4",
            },
            {
                installmentNumber: 5,
                installmentsCovered: 1,
                isFullPayoff: false,
                amount: 750000,
                paidAt: c3PrevDue5,
                previousDueDate: c3PrevDue5,
                transactionId: c3Tx5._id as any,
                linkedIncomeId: null,
                note: "Cicilan bulan ke-5",
            },
        ];
        await c3.save();
        createdCredits.push({ title: c3.title, id: String(c3._id), state: "active/due_today (5/6)" });

        // Credit 4: Upcoming 12-month plan (0/12 paid)
        const c4NextDue = addDaysUtc(todayUtc, 14);
        const c4 = await CreditModel.create({
            user: userId,
            title: "QA Kulkas 12x",
            provider: "Home Credit",
            installmentAmount: 400000,
            totalInstallments: 12,
            totalAmount: 4800000,
            paidInstallments: 0,
            dueDay: c4NextDue.getUTCDate(),
            startDate: c4NextDue,
            nextDueDate: c4NextDue,
            reminderDaysBefore: 3,
            category: billCatId,
            status: "active",
            notes: "QA seed: upcoming credit due in 14 days",
            payments: [],
        });
        createdCredits.push({ title: c4.title, id: String(c4._id), state: "active/upcoming (0/12)" });

        // Credit 5: Completed via Full Payoff (#1 regular + #2-#3 Full Payoff)
        const c5Start = addDaysUtc(todayUtc, -60);
        const c5PayoffDate = addDaysUtc(todayUtc, -30);
        const c5 = await CreditModel.create({
            user: userId,
            title: "QA Headset Lunas",
            provider: "Akulaku",
            installmentAmount: 300000,
            totalInstallments: 3,
            totalAmount: 900000,
            paidInstallments: 3,
            dueDay: c5Start.getUTCDate(),
            startDate: c5Start,
            nextDueDate: null,
            reminderDaysBefore: 3,
            category: billCatId,
            status: "completed",
            notes: "QA seed: completed via Full Payoff (#2-#3)",
            payments: [],
        });
        const c5Tx1 = await TransactionModel.create({
            user: userId,
            type: "Expense",
            amount: 300000,
            description: "QA Headset Lunas (Installment 1/3)",
            category: billCatId,
            creditId: c5._id,
            date: c5Start,
        });
        const c5TxPayoff = await TransactionModel.create({
            user: userId,
            type: "Expense",
            amount: 600000,
            description: "QA Headset Lunas (Full Payoff 2-3/3)",
            category: billCatId,
            creditId: c5._id,
            date: c5PayoffDate,
        });
        c5.payments = [
            {
                installmentNumber: 1,
                installmentsCovered: 1,
                isFullPayoff: false,
                amount: 300000,
                paidAt: c5Start,
                previousDueDate: c5Start,
                transactionId: c5Tx1._id as any,
                linkedIncomeId: null,
                note: "Cicilan pertama",
            },
            {
                installmentNumber: 2,
                installmentsCovered: 2,
                isFullPayoff: true,
                amount: 600000,
                paidAt: c5PayoffDate,
                previousDueDate: c5PayoffDate,
                transactionId: c5TxPayoff._id as any,
                linkedIncomeId: null,
                note: "Lunas awal via QA seed",
            },
        ];
        await c5.save();
        createdCredits.push({ title: c5.title, id: String(c5._id), state: "completed/full_payoff (3/3)" });

        const [catCount, incCount, expCount, creditCount] = await Promise.all([
            CategoryModel.countDocuments({ user: userId }),
            TransactionModel.countDocuments({ user: userId, type: "Income" }),
            TransactionModel.countDocuments({ user: userId, type: "Expense" }),
            CreditModel.countDocuments({ user: userId }),
        ]);

        console.log("=== QA Seed Complete ===");
        console.log(`Email       : ${qaEmail}`);
        console.log(`Password    : ${qaPassword}`);
        console.log(`Name        : ${qaName}`);
        console.log(`Timezone    : ${qaTimezone}`);
        console.log(`User ID     : ${String(userId)}`);
        console.log(`Password OK : ${passwordVerified}`);
        console.log(`Categories  : ${catCount}`);
        console.log(`Incomes     : ${incCount}`);
        console.log(`Expenses    : ${expCount} (4 standalone + 6 credit payments)`);
        console.log(`Credits     : ${creditCount}`);
        for (const cr of createdCredits) {
            console.log(`  - ${cr.title} | ${cr.id} | ${cr.state}`);
        }
    } finally {
        await mongoose.disconnect();
    }
}

main().catch((err) => {
    console.error("QA seed failed:", err instanceof Error ? err.message : err);
    process.exit(1);
});
