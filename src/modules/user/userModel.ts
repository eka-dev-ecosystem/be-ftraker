import { Document, model, Schema } from 'mongoose';

export interface DeviceToken {
    token: string;
    platform: string;
    updatedAt: Date;
}

export interface User extends Document {
    name: string;
    email: string;
    token: string[];
    password?: string | null;
    phone_number?: string;
    chatbot_enabled: boolean;
    google_id?: string | null;
    google_email?: string | null;
    apple_id?: string | null;
    apple_email?: string | null;
    timezone?: string;
    deviceTokens?: DeviceToken[];
}

const userSchema = new Schema<User>({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    token: [{ type: String }],
    password: { type: String, required: false, default: null },
    phone_number: { type: String, sparse: true },
    chatbot_enabled: { type: Boolean, default: false },
    google_id: { type: String, default: null, sparse: true },
    google_email: { type: String, default: null },
    apple_id: { type: String, default: null, sparse: true },
    apple_email: { type: String, default: null },
    timezone: { type: String, default: "UTC" },
    deviceTokens: {
        type: [
            {
                token: { type: String, required: true },
                platform: { type: String, default: "unknown" },
                updatedAt: { type: Date, default: Date.now },
            },
        ],
        default: [],
    },
}, { timestamps: true });

export default model<User>('User', userSchema);
