import fs from "node:fs";
import { initializeApp, getApps, cert, type ServiceAccount } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import Config from "../../config";
import logger from "../../utils/logger";

export interface FcmSendResult {
    disabled?: boolean;
    successCount: number;
    failureCount: number;
    totalTokens: number;
    invalidTokens: string[];
    errors: string[];
}

let initialized = false;
let messagingClient: Messaging | null = null;

function parseServiceAccount(): ServiceAccount | null {
    const b64 = Config.FCM_CREDENTIALS_BASE64.trim();
    const rawKey = Config.FCM_SERVICE_ACCOUNT_KEY.trim();
    const filePath = Config.FCM_CREDENTIALS_FILE.trim();

    if (b64) {
        const decoded = Buffer.from(b64, "base64").toString("utf8");
        return JSON.parse(decoded) as ServiceAccount;
    }

    if (rawKey) {
        if (rawKey.startsWith("{")) {
            return JSON.parse(rawKey) as ServiceAccount;
        }
        const decoded = Buffer.from(rawKey, "base64").toString("utf8");
        return JSON.parse(decoded) as ServiceAccount;
    }

    if (filePath && fs.existsSync(filePath)) {
        const contents = fs.readFileSync(filePath, "utf8");
        return JSON.parse(contents) as ServiceAccount;
    }

    return null;
}

function getMessagingClient(): Messaging | null {
    if (initialized) return messagingClient;
    initialized = true;

    try {
        const sa = parseServiceAccount();
        if (!sa) {
            logger.warn("[FCM] No Firebase service account configured (push notifications disabled).");
            return null;
        }

        const existingApps = getApps();
        const app = existingApps.length > 0
            ? existingApps[0]!
            : initializeApp({
                  credential: cert(sa),
                  projectId: Config.FCM_PROJECT_ID || sa.projectId,
              });

        messagingClient = getMessaging(app);
        logger.info("[FCM] Firebase Admin Messaging initialized successfully.");
        return messagingClient;
    } catch (err) {
        logger.error(`[FCM] Failed to initialize Firebase Admin: ${(err as Error).message}`);
        return null;
    }
}

export async function sendCreditReminderPush(params: {
    tokens: string[];
    title: string;
    body: string;
    data?: Record<string, string>;
}): Promise<FcmSendResult> {
    const uniqueTokens = Array.from(new Set(params.tokens.map((t) => t.trim()).filter(Boolean)));
    if (uniqueTokens.length === 0) {
        return {
            successCount: 0,
            failureCount: 0,
            totalTokens: 0,
            invalidTokens: [],
            errors: [],
        };
    }

    const client = getMessagingClient();
    if (!client) {
        return {
            disabled: true,
            successCount: 0,
            failureCount: 0,
            totalTokens: uniqueTokens.length,
            invalidTokens: [],
            errors: ["FCM credentials not configured"],
        };
    }

    const response = await client.sendEachForMulticast({
        tokens: uniqueTokens,
        notification: {
            title: params.title,
            body: params.body,
        },
        data: params.data || {},
        android: {
            priority: "high",
            notification: {
                channelId: "ftracker_credit_reminders",
                sound: "default",
                priority: "high",
            },
        },
        apns: {
            headers: {
                "apns-priority": "10",
            },
            payload: {
                aps: {
                    sound: "default",
                    contentAvailable: true,
                },
            },
        },
    });

    const invalidTokens: string[] = [];
    const errors: string[] = [];

    response.responses.forEach((resp, idx) => {
        if (!resp.success && resp.error) {
            const code = resp.error.code || "";
            errors.push(`token[${idx}]: ${code} ${resp.error.message}`);
            if (
                code === "messaging/registration-token-not-registered" ||
                code === "messaging/invalid-registration-token" ||
                code === "messaging/invalid-argument"
            ) {
                invalidTokens.push(uniqueTokens[idx]);
            }
        }
    });

    logger.info(
        `[FCM] Push dispatched (success=${response.successCount}, failure=${response.failureCount}, total=${uniqueTokens.length})`
    );

    return {
        successCount: response.successCount,
        failureCount: response.failureCount,
        totalTokens: uniqueTokens.length,
        invalidTokens,
        errors,
    };
}
