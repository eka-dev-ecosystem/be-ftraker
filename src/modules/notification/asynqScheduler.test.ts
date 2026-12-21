import assert from "node:assert/strict";
import { computeCreditReminderJobs, encodeAsynqTaskMessage } from "./asynqScheduler";

// 1. Schedule calculation (future due date with 3-day lead time)
const now = new Date("2026-12-21T01:00:00.000Z"); // 08:00 WIB on Dec 21
const futureJobs = computeCreditReminderJobs(
    {
        _id: "65a1b2c3d4e5f60718293a4b",
        status: "active",
        nextDueDate: "2026-12-26T00:00:00.000Z",
        reminderDaysBefore: 3,
    },
    "Asia/Jakarta",
    now
);
assert.equal(futureJobs.length, 2, "Should schedule both due_soon and due_today");
assert.equal(futureJobs[0].stage, "due_soon");
assert.equal(futureJobs[0].taskId, "ftracker_credit:65a1b2c3d4e5f60718293a4b:due_soon");
assert.equal(futureJobs[0].processAt.toISOString(), "2026-12-23T02:00:00.000Z", "09:00 WIB = 02:00 UTC");
assert.equal(futureJobs[1].stage, "due_today");
assert.equal(futureJobs[1].processAt.toISOString(), "2026-12-26T02:00:00.000Z", "09:00 WIB = 02:00 UTC");

// 2. Due today after 09:00 WIB schedules immediate +15s alert
const afternoonNow = new Date("2026-12-21T04:00:00.000Z"); // 11:00 WIB
const sameDayJobs = computeCreditReminderJobs(
    {
        _id: "credit1",
        status: "active",
        nextDueDate: "2026-12-21T00:00:00.000Z",
        reminderDaysBefore: 3,
    },
    "Asia/Jakarta",
    afternoonNow
);
assert.equal(sameDayJobs.length, 1);
assert.equal(sameDayJobs[0].stage, "due_today");
assert.equal(sameDayJobs[0].processAt.getTime(), afternoonNow.getTime() + 15_000);

// 3. Completed credit schedules nothing
const completedJobs = computeCreditReminderJobs(
    {
        _id: "credit2",
        status: "completed",
        nextDueDate: "2026-12-26T00:00:00.000Z",
        reminderDaysBefore: 3,
    },
    "Asia/Jakarta",
    now
);
assert.equal(completedJobs.length, 0);

// 4. Proto3 wire encoding check (emit base64 if --emit-b64 passed for Go cross-decode test)
const payload = Buffer.from(
    JSON.stringify({
        url: "https://be-ftracker.example.com/api/v1/credits/reminders/trigger",
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Internal-Token": "test-secret" },
        body: '{"credit_id":"abc123","stage":"due_today","due_date":"2026-12-26"}',
    }),
    "utf8"
);
const encoded = encodeAsynqTaskMessage({
    id: "ftracker_credit:abc123:due_today",
    type: "task:http_post",
    payload,
    queue: "default",
    retry: 3,
    timeout: 30,
});
assert.ok(encoded.length > 0);

if (process.argv.includes("--emit-b64")) {
    process.stdout.write(encoded.toString("base64"));
} else {
    console.log(`✅ All asynqScheduler unit tests passed! (encoded bytes=${encoded.length})`);
}
