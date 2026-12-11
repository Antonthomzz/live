
import got from "got";
import FormData from "form-data";
import { spawn } from "node:child_process";

const api = got.extend({
    prefixUrl: "https://streamlabs.com/api/v5/slobs/tiktok/",
    headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) StreamlabsDesktop/1.17.0 Chrome/122.0.6261.156 Safari/537.36",
        authorization: `Bearer c467dade5f1c10afdfa0bf5e1`
    },
    timeout: { request: 30000 }
});


const form = new FormData();

form.append("title", "Duck Live 24/7");
form.append("device_platform", "win32");
form.append("category", "");
form.append("audience_type", "0");

// Kirim multipart sebagai Buffer
const session = await api.post("stream/start", {
    body: form.getBuffer(),
    headers: {
        ...form.getHeaders(),
        "content-length": form.getLengthSync()
    }
}).json();

if (!session.id || !session.rtmp || !session.key) {
    throw new Error(`Gagal membuat sesi LIVE: ${JSON.stringify(session)}`);
}

console.log("[LIVE] Session ID:", session.id);
console.log("[LIVE] RTMP:", session.rtmp);
console.log("[LIVE] Starting FFmpeg...");

const args = [
    "-hide_banner",
    "-loglevel", "warning",

    "-thread_queue_size", "512",
    "-stream_loop", "-1",
    "-re",
    "-i", "videos.mp4",

    "-map", "0:v:0",
    "-map", "0:a:0?",

    "-c:v", "libx264",
    "-preset", "veryfast",
    "-tune", "zerolatency",
    "-b:v", "2500k",
    "-maxrate", "2500k",
    "-bufsize", "5000k",
    "-pix_fmt", "yuv420p",
    "-r", "30",
    "-g", "60",
    "-keyint_min", "60",
    "-sc_threshold", "0",

    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "44100",
    "-ac", "2",

    "-flvflags", "no_duration_filesize",
    "-max_muxing_queue_size", "1024",
    "-f", "flv",
    `${session.rtmp.replace(/\/$/, "")}/${session.key}`
];

let ffmpegProcess = null;
let reconnectTimer = null;
let stopping = false;

function scheduleReconnect() {
    if (stopping || reconnectTimer) return;

    console.log("[LIVE] Reconnecting in 5 seconds...");

    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        start();
    }, 5000);
}

function start() {
    if (stopping || ffmpegProcess) return;

    console.log("[LIVE] Connecting to TikTok...");

    const child = spawn("ffmpeg", args, {
        stdio: ["ignore", "ignore", "pipe"]
    });

    ffmpegProcess = child;

    child.stderr.on("data", data => {
        const message = data.toString().trim();
        if (message) console.log(`[FFmpeg] ${message}`);
    });

    child.once("error", error => {
        console.error("[FFmpeg Error]", error.message);
    });

    child.once("close", (code, signal) => {
        if (ffmpegProcess === child) {
            ffmpegProcess = null;
        }

        console.log(`[LIVE] Disconnected (${code}/${signal})`);
        scheduleReconnect();
    });
}

function shutdown() {
    if (stopping) return;

    stopping = true;
    console.log("[LIVE] Stopping...");

    clearTimeout(reconnectTimer);
    reconnectTimer = null;

    if (ffmpegProcess) {
        ffmpegProcess.kill("SIGTERM");
    }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

start();
