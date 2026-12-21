import { createClient } from "redis";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import Config from "../../config";
import getClientRedis from "../../databases/redis";
import logger from "../../utils/logger";

export const ASYNQ_TASK_TYPE_HTTP_POST = "task:http_post";
const ASYNQ_ALL_QUEUES_KEY = "asynq:queues";

export interface AsynqTaskInput {
    id: string;
    type: string;
    payload: Buffer;
    queue: string;
    retry?: number;
    timeout?: number;
}

export interface CreditReminderScheduleTarget {
    _id: any;
    status?: string;
    nextDueDate?: Date | string | null;
    reminderDaysBefore?: number;
}

export interface ScheduledReminderJob {
    stage: "due_soon" | "due_today";
    taskId: string;
    processAt: Date;
    dueDateYmd: string;
}

let dedicatedAsynqClient: ReturnType<typeof createClient> | null = null;

async function getAsynqRedisClient(): Promise<any | null> {
    const targetUrl = Config.ASYNQ_REDIS_URL;
    if (!targetUrl || targetUrl === Config.REDIS_URL) {
        return getClientRedis();
    }

    try {
        if (!dedicatedAsynqClient) {
            dedicatedAsynqClient = createClient({
                url: targetUrl,
                socket: {
                    reconnectStrategy: (retries) => {
                        if (retries > 10) return new Error("Asynq Redis reconnect failed");
                        return Math.min(retries * 50, 500);
                    },
                    keepAlive: true,
                },
            });
            dedicatedAsynqClient.on("error", (err) => {
                logger.error(`[AsynqScheduler] Redis error: ${err.message}`);
            });
        }
        if (!dedicatedAsynqClient.isOpen) {
            await dedicatedAsynqClient.connect();
        }
        return dedicatedAsynqClient;
    } catch (err) {
        logger.error(`[AsynqScheduler] Failed to connect dedicated Redis: ${(err as Error).message}`);
        return null;
    }
}

function encodeVarint(value: number | bigint): Buffer {
    let n = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
    if (n < 0n) {
        n = BigInt.asUintN(64, n);
    }
    const bytes: number[] = [];
    while (n >= 0x80n) {
        bytes.push(Number((n & 0x7fn) | 0x80n));
        n >>= 7n;
    }
    bytes.push(Number(n));
    return Buffer.from(bytes);
}

function encodeLengthDelimited(fieldNumber: number, data: Buffer): Buffer {
    const tag = (fieldNumber << 3) | 2;
    return Buffer.concat([encodeVarint(tag), encodeVarint(data.length), data]);
}

function encodeVarintField(fieldNumber: number, value: number): Buffer {
    if (!value) return Buffer.alloc(0);
    const tag = (fieldNumber << 3) | 0;
    return Buffer.concat([encodeVarint(tag), encodeVarint(value)]);
}

/**
 * Encodes a task into the exact Proto3 binary format expected by `hibiken/asynq v0.26.0`
 * (`internal/proto/asynq.proto` -> `TaskMessage`).
 */
export function encodeAsynqTaskMessage(task: AsynqTaskInput): Buffer {
    const parts: Buffer[] = [
        encodeLengthDelimited(1, Buffer.from(task.type, "utf8")),
        encodeLengthDelimited(2, task.payload),
        encodeLengthDelimited(3, Buffer.from(task.id, "utf8")),
        encodeLengthDelimited(4, Buffer.from(task.queue, "utf8")),
    ];
    if (task.retry && task.retry > 0) {
        parts.push(encodeVarintField(5, task.retry));
    }
    if (task.timeout && task.timeout > 0) {
        parts.push(encodeVarintField(8, task.timeout));
    }
    return Buffer.concat(parts);
}

function queuePrefix(queue: string): string {
    return `asynq:{${queue}}:`;
}

function taskKey(queue: string, id: string): string {
    return `${queuePrefix(queue)}t:${id}`;
}

function matchesTaskPrefix(taskId: string, prefix: string): boolean {
    return taskId === prefix || taskId.startsWith(`${prefix}:`) || taskId.startsWith(`${prefix}_`);
}

function toYmdUtc(input: Date | string): string {
    const str = typeof input === "string" ? input : input.toISOString();
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    const d = new Date(input);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

/**
 * Computes which Asynq delayed jobs should be scheduled for an active credit plan
 * (at 09:00 local time in the user's timezone).
 */
export function computeCreditReminderJobs(
    credit: CreditReminderScheduleTarget,
    timezone: string = "UTC",
    now: Date = new Date()
): ScheduledReminderJob[] {
    if (credit.status !== "active" || !credit.nextDueDate) return [];

    const creditId = String(credit._id);
    const dueDateYmd = toYmdUtc(credit.nextDueDate);
    const [year, month, day] = dueDateYmd.split("-").map((v) => parseInt(v, 10));
    const reminderDaysBefore = Math.max(0, Math.floor(Number(credit.reminderDaysBefore ?? 3)));
    const safeTz = timezone || "UTC";

    const jobs: ScheduledReminderJob[] = [];

    // 1. Pre-due reminder (e.g., H-3 / H-1 / H-7 at 09:00 local time)
    if (reminderDaysBefore > 0) {
        const dueSoonCalendar = new Date(Date.UTC(year, month - 1, day - reminderDaysBefore));
        const dueSoonLocal = new Date(
            dueSoonCalendar.getUTCFullYear(),
            dueSoonCalendar.getUTCMonth(),
            dueSoonCalendar.getUTCDate(),
            9,
            0,
            0,
            0
        );
        const dueSoonAt = fromZonedTime(dueSoonLocal, safeTz);
        if (dueSoonAt.getTime() > now.getTime()) {
            jobs.push({
                stage: "due_soon",
                taskId: `ftracker_credit:${creditId}:due_soon`,
                processAt: dueSoonAt,
                dueDateYmd,
            });
        }
    }

    // 2. Due-today reminder (on due date at 09:00 local time; or +15s if created today after 09:00)
    const dueTodayLocal = new Date(year, month - 1, day, 9, 0, 0, 0);
    const dueTodayAt = fromZonedTime(dueTodayLocal, safeTz);
    const nowZoned = toZonedTime(now, safeTz);
    const todayYmd = `${nowZoned.getFullYear()}-${String(nowZoned.getMonth() + 1).padStart(2, "0")}-${String(nowZoned.getDate()).padStart(2, "0")}`;

    if (dueTodayAt.getTime() > now.getTime()) {
        jobs.push({
            stage: "due_today",
            taskId: `ftracker_credit:${creditId}:due_today`,
            processAt: dueTodayAt,
            dueDateYmd,
        });
    } else if (dueDateYmd === todayYmd) {
        jobs.push({
            stage: "due_today",
            taskId: `ftracker_credit:${creditId}:due_today`,
            processAt: new Date(now.getTime() + 15_000),
            dueDateYmd,
        });
    }

    return jobs;
}

export async function deleteAsynqTasksByPrefix(prefix: string, queue: string = Config.ASYNQ_QUEUE): Promise<void> {
    const client = await getAsynqRedisClient();
    if (!client) return;

    const qPrefix = queuePrefix(queue);
    const zsetStates = ["scheduled", "retry", "completed", "archived"];

    for (const state of zsetStates) {
        const key = `${qPrefix}${state}`;
        const members: string[] = await client.zRange(key, 0, -1);
        for (const id of members) {
            if (!matchesTaskPrefix(id, prefix)) continue;
            const tKey = taskKey(queue, id);
            const currentState = await client.hGet(tKey, "state");
            if (currentState === "active") continue;
            await client.zRem(key, id);
            await client.del(tKey);
        }
    }

    const pendingKey = `${qPrefix}pending`;
    const pendingIds: string[] = await client.lRange(pendingKey, 0, -1);
    for (const id of pendingIds) {
        if (!matchesTaskPrefix(id, prefix)) continue;
        const tKey = taskKey(queue, id);
        const currentState = await client.hGet(tKey, "state");
        if (currentState === "active") continue;
        await client.lRem(pendingKey, 0, id);
        await client.del(tKey);
    }

    // Fallback exact key cleanup if orphaned
    const exactKey = taskKey(queue, prefix);
    const exactState = await client.hGet(exactKey, "state");
    if (exactState && exactState !== "active") {
        await client.del(exactKey);
    }
}

async function enqueueScheduledHttpTask(params: {
    taskId: string;
    processAt: Date;
    triggerUrl: string;
    headers: Record<string, string>;
    body: string;
    queue: string;
}): Promise<void> {
    const client = await getAsynqRedisClient();
    if (!client) return;

    const httpPayload = JSON.stringify({
        url: params.triggerUrl,
        method: "POST",
        headers: params.headers,
        body: params.body,
    });

    const encodedMsg = encodeAsynqTaskMessage({
        id: params.taskId,
        type: ASYNQ_TASK_TYPE_HTTP_POST,
        payload: Buffer.from(httpPayload, "utf8"),
        queue: params.queue,
        retry: 3,
        timeout: 30,
    });

    const qPrefix = queuePrefix(params.queue);
    const tKey = taskKey(params.queue, params.taskId);
    const scheduledKey = `${qPrefix}scheduled`;
    const unixSeconds = Math.floor(params.processAt.getTime() / 1000);

    await client.sAdd(ASYNQ_ALL_QUEUES_KEY, params.queue);
    await client.hSet(tKey, {
        msg: encodedMsg,
        state: "scheduled",
    });
    await client.zAdd(scheduledKey, {
        score: unixSeconds,
        value: params.taskId,
    });
}

export async function cancelCreditReminders(creditId: string): Promise<void> {
    try {
        await deleteAsynqTasksByPrefix(`ftracker_credit:${creditId}`, Config.ASYNQ_QUEUE);
        logger.debug(`[AsynqScheduler] Cancelled reminders for credit ${creditId}`);
    } catch (err) {
        logger.warn(`[AsynqScheduler] Failed to cancel reminders for ${creditId}: ${(err as Error).message}`);
    }
}

export async function scheduleCreditReminders(
    credit: CreditReminderScheduleTarget,
    timezone: string = "UTC"
): Promise<void> {
    const creditId = String(credit._id);
    try {
        await deleteAsynqTasksByPrefix(`ftracker_credit:${creditId}`, Config.ASYNQ_QUEUE);

        if (!Config.REMINDER_ENABLED) return;
        if (credit.status !== "active" || !credit.nextDueDate) return;
        if (!Config.REMINDER_WEBHOOK_SECRET) {
            logger.warn(`[AsynqScheduler] REMINDER_WEBHOOK_SECRET not configured; skipping schedule for credit ${creditId}`);
            return;
        }

        const jobs = computeCreditReminderJobs(credit, timezone);
        if (jobs.length === 0) return;

        const triggerUrl = `${Config.APP_URL}/api/v1/credits/reminders/trigger`;
        const headers = {
            "Content-Type": "application/json",
            "X-Internal-Token": Config.REMINDER_WEBHOOK_SECRET,
            "X-Webhook-Secret": Config.REMINDER_WEBHOOK_SECRET,
        };

        for (const job of jobs) {
            await enqueueScheduledHttpTask({
                taskId: job.taskId,
                processAt: job.processAt,
                triggerUrl,
                headers,
                body: JSON.stringify({
                    credit_id: creditId,
                    stage: job.stage,
                    due_date: job.dueDateYmd,
                }),
                queue: Config.ASYNQ_QUEUE,
            });
            logger.info(
                `[AsynqScheduler] Scheduled ${job.taskId} at ${job.processAt.toISOString()} -> ${triggerUrl}`
            );
        }
    } catch (err) {
        logger.warn(`[AsynqScheduler] Failed to schedule reminders for ${creditId}: ${(err as Error).message}`);
    }
}
