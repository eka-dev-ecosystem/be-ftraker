import dotenv from "dotenv";

dotenv.config();

class Config {
    public static readonly PORT = process.env.PORT || 3003;
    public static readonly MONGO_URI = process.env.MONGO_DB_URL;
    public static readonly MODE = process.env.NODE_ENV === "development" ? "development" : "production";
    public static readonly JWT_SECRET = process.env.SECRET_KEY;
    public static readonly GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
    public static readonly GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
    public static readonly REDIS_URL = process.env.REDIS_URL;
    public static readonly SMTP_HOST = process.env.SMTP_HOST;
    public static readonly SMTP_PORT = process.env.SMTP_PORT;
    public static readonly SMTP_USER = process.env.SMTP_USER;
    public static readonly SMTP_PASS = process.env.SMTP_PASS;
    public static readonly N8N_WEBHOOK_SECRET = process.env.N8N_WEBHOOK_SECRET || "your-webhook-secret";
    public static readonly N8N_API_KEY = process.env.N8N_API_KEY || "your-api-key";

    // Reminders, Asynq, FCM & Resend
    public static readonly REMINDER_ENABLED = process.env.REMINDER_ENABLED !== "false";
    public static readonly APP_URL = (
        process.env.APP_URL ||
        process.env.WEBHOOK_BASE_URL ||
        "http://localhost:3003"
    ).replace(/\/+$/, "");
    public static readonly WEB_APP_URL = (
        process.env.WEB_APP_URL ||
        "https://f-tracker.eka-dev.cloud"
    ).replace(/\/+$/, "");
    public static readonly REMINDER_WEBHOOK_SECRET =
        process.env.REMINDER_WEBHOOK_SECRET ||
        process.env.INTERNAL_TOKEN ||
        "";
    public static readonly ASYNQ_REDIS_URL = process.env.ASYNQ_REDIS_URL || process.env.REDIS_URL;
    public static readonly ASYNQ_QUEUE = process.env.ASYNQ_QUEUE || "default";

    public static readonly FCM_PROJECT_ID = process.env.FCM_PROJECT_ID || "";
    public static readonly FCM_CREDENTIALS_BASE64 = process.env.FCM_CREDENTIALS_BASE64 || "";
    public static readonly FCM_SERVICE_ACCOUNT_KEY = process.env.FCM_SERVICE_ACCOUNT_KEY || "";
    public static readonly FCM_CREDENTIALS_FILE = process.env.FCM_CREDENTIALS_FILE || "";

    public static readonly RESEND_API_KEY = process.env.RESEND_API_KEY || "";
    public static readonly RESEND_FROM_EMAIL =
        process.env.RESEND_FROM_EMAIL || "FTraker <no-reply@eka-dev.cloud>";
}

export default Config;
