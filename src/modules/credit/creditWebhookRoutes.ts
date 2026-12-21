import { Router } from "express";
import CreditService from "./creditService";

const webhookRouter = Router();

// Invoked by external worker-asynq via HTTP POST (verifies X-Internal-Token / X-Webhook-Secret)
webhookRouter.post("/credits/reminders/trigger", CreditService.triggerCreditReminder);

export default webhookRouter;
