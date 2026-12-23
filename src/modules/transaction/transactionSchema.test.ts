import test from "node:test";
import assert from "node:assert/strict";
import { ZodError } from "zod";
import { createTransactionBodySchema, updateTransactionBodySchema } from "./transactionSchema";
import { payCreditBodySchema } from "../credit/creditSchema";

const VALID_OBJECT_ID_LOWER = "507f1f77bcf86cd799439011";
const VALID_OBJECT_ID_UPPER = "507F1F77BCF86CD799439011";

test("updateTransactionBodySchema ignores linkedIncomeId for Income", () => {
    for (const value of ["", null, undefined, "stale-non-object-id"]) {
        assert.doesNotThrow(() => {
            updateTransactionBodySchema.parse({
                type: "Income",
                amount: 100000,
                description: "Salary",
                linkedIncomeId: value,
            });
        });
    }
});

test("createTransactionBodySchema ignores linkedIncomeId for Income", () => {
    for (const value of ["", null, undefined, "stale-non-object-id"]) {
        assert.doesNotThrow(() => {
            createTransactionBodySchema.parse({
                type: "income",
                amount: 250000,
                description: "Bonus",
                linkedIncomeId: value,
            });
        });
    }
});

test("transaction schemas allow empty, null, undefined, and valid ObjectId for Expense", () => {
    const validValues = ["", "   ", null, undefined, VALID_OBJECT_ID_LOWER, VALID_OBJECT_ID_UPPER];

    for (const value of validValues) {
        assert.doesNotThrow(() => {
            updateTransactionBodySchema.parse({
                type: "Expense",
                amount: 50000,
                description: "Coffee",
                linkedIncomeId: value,
            });
        });

        assert.doesNotThrow(() => {
            createTransactionBodySchema.parse({
                type: "expense",
                amount: 50000,
                description: "Lunch",
                linkedIncomeId: value,
            });
        });
    }
});

test("transaction schemas reject invalid non-empty linkedIncomeId for Expense", () => {
    for (const schema of [createTransactionBodySchema, updateTransactionBodySchema]) {
        assert.throws(
            () =>
                schema.parse({
                    type: "Expense",
                    amount: 50000,
                    description: "Groceries",
                    linkedIncomeId: "invalid-id",
                }),
            (err: unknown) => {
                assert.ok(err instanceof ZodError);
                assert.equal(err.issues.length, 1);
                assert.deepEqual(err.issues[0].path, ["linkedIncomeId"]);
                assert.equal(err.issues[0].message, "Invalid ObjectId");
                return true;
            }
        );
    }
});

test("payCreditBodySchema allows empty, null, undefined, and valid ObjectId and rejects bad non-empty ID", () => {
    for (const value of ["", "   ", null, undefined, VALID_OBJECT_ID_LOWER, VALID_OBJECT_ID_UPPER]) {
        assert.doesNotThrow(() => {
            payCreditBodySchema.parse({
                amount: 500000,
                linkedIncomeId: value,
            });
        });
    }

    assert.throws(
        () =>
            payCreditBodySchema.parse({
                amount: 500000,
                linkedIncomeId: "bad-id",
            }),
        (err: unknown) => {
            assert.ok(err instanceof ZodError);
            assert.deepEqual(err.issues[0].path, ["linkedIncomeId"]);
            assert.equal(err.issues[0].message, "Invalid linked income ID");
            return true;
        }
    );
});

test("payCreditBodySchema handles payOff boolean and defaults to false", () => {
    const omitted = payCreditBodySchema.parse({ amount: 500000 });
    assert.equal(omitted.payOff, false);

    const enabled = payCreditBodySchema.parse({ amount: 1500000, payOff: true });
    assert.equal(enabled.payOff, true);

    const disabled = payCreditBodySchema.parse({ amount: 500000, payOff: false });
    assert.equal(disabled.payOff, false);
});
