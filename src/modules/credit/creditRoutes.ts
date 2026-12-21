import { Router } from "express";
import CreditService from "./creditService";
import { wrappingDbTransaction } from "../../utils/db";

const router = Router();

// Register specific paths BEFORE /:creditId so Express does not treat them as an ID
router.get("/credits/reminders", CreditService.getCreditReminders);
router.post("/credits/reminders/test", CreditService.sendTestReminder);
router.get("/credits", CreditService.getCredits);
router.get("/credits/:creditId", CreditService.getCreditById);

router.post("/credits", wrappingDbTransaction(CreditService.createCredit));
router.put("/credits/:creditId", wrappingDbTransaction(CreditService.updateCredit));
router.delete("/credits/:creditId", wrappingDbTransaction(CreditService.deleteCredit));

router.post("/credits/:creditId/pay", wrappingDbTransaction(CreditService.payInstallment));
router.post("/credits/:creditId/undo-payment", wrappingDbTransaction(CreditService.undoLastPayment));

export default router;
