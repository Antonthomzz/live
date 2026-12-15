import got from "got";
import FormData from "form-data";

import { spawn } from "node:child_process";


let ffmpegProcess=null;
let reconnectTimer=null;
let stopping=false;

const form = new FormData();

form.append("title", "Tidur dulu jangan ganggu #live #fyp");
form.append("device_platform", "iphone");
form.append("category", "");
form.append("audience_type", "0");

const session = await got.post("https://streamlabs.com/api/v5/slobs/tiktok/stream/start", {
    body: form.getBuffer(),
    headers: {
        ...form.getHeaders(),
        "content-length": form.getLengthSync(),
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) StreamlabsDesktop/1.17.0 Chrome/122.0.6261.156 Safari/537.36",
        "authorization": "Bearer c467dade5f1c10afdfa0bf5e1"
    }
}).json();

if (!session.id || !session.rtmp || !session.key) {
    throw new Error(`Gagal membuat sesi LIVE: ${JSON.stringify(session)}`);
}

console.log("[LIVE] Key:", session.key);
console.log("[LIVE] RTMP:", session.rtmp);

const args = [
    "-hide_banner",
    "-loglevel", "warning",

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
    "-sc_threshold", "0",
    "-force_key_frames", "expr:gte(t,n_forced*2)",

    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "44100",
    "-ac", "2",

    "-flvflags", "no_duration_filesize",
    "-max_muxing_queue_size", "1024",
    "-f", "flv",

    `${session.rtmp.replace(/\/$/, "")}/${session.key}`
];

function start() {
    if (stopping || ffmpegProcess) return;

    console.log("[LIVE] Connecting to TikTok...");

    const child = spawn("ffmpeg", args, {
        stdio: ["ignore", "ignore", "pipe"]
    });

    ffmpegProcess = child;

    child.stderr.on("data", data => {
        const message = data.toString().trim();

        if (message) {
            console.log(`[FFmpeg] ${message}`);
        }
    });

    child.once("error", error => {
        console.error("[FFmpeg ERROR]", error.message);
    });

    child.once("close", (code, signal) => {
        if (ffmpegProcess === child) {
            ffmpegProcess = null;
        }

        console.log(`[LIVE] Disconnected (${code}/${signal})`);

        if (!stopping && !reconnectTimer) {
            reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                start();
            }, 5000);
        }
    });
}

async function shutdown() {
    if (stopping) return;

    stopping = true;

    clearTimeout(reconnectTimer);

    if (ffmpegProcess) {
        ffmpegProcess.kill("SIGTERM");
        ffmpegProcess = null;
    }

    console.log("[LIVE] Stopped.");
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

start();
