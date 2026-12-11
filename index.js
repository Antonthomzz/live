
import got from "got";
import FormData from "form-data";

import { spawn } from "node:child_process";
import { once } from "node:events";
import {
    TikTokLiveConnection,
    WebcastEvent,
    ControlEvent
} from "tiktok-live-connector";

const USERNAME = "saton.io";
const TOKEN = "c467dade5f1c10afdfa0bf5e1";

if (!TOKEN) throw new Error("STREAMLABS_TOKEN belum diatur");

const api = got.extend({
    prefixUrl: "https://streamlabs.com/api/v5/slobs/tiktok/",
    headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) StreamlabsDesktop/1.17.0 Chrome/122.0.6261.156 Safari/537.36",
        authorization: `Bearer ${TOKEN}`
    },
    timeout: { request: 30000 }
});

const FRAME_SIZE = 17640;
const MAX_QUEUE = 50;

let ffmpegProcess = null;
let reconnectTimer = null;
let stopping = false;
let audioOffset = 0;

const audioQueue = [];

function decodeAudio(file) {
    return new Promise((resolve, reject) => {
        const decoder = spawn("ffmpeg", [
            "-hide_banner",
            "-loglevel", "error",
            "-i", file,
            "-f", "s16le",
            "-acodec", "pcm_s16le",
            "-ar", "44100",
            "-ac", "2",
            "pipe:1"
        ], {
            stdio: ["ignore", "pipe", "pipe"]
        });

        const chunks = [];
        let errorOutput = "";

        decoder.stdout.on("data", chunk => chunks.push(chunk));
        decoder.stderr.on("data", chunk => {
            errorOutput += chunk.toString();
        });

        decoder.once("error", reject);

        decoder.once("close", code => {
            if (code !== 0) {
                return reject(new Error(errorOutput || `Decoder exited ${code}`));
            }

            resolve(Buffer.concat(chunks));
        });
    });
}

const sound = await decodeAudio("follow.mp3");

function playSound() {
    if (stopping) return;

    if (audioQueue.length >= MAX_QUEUE) {
        console.log("[AUDIO] Queue full");
        return;
    }

    audioQueue.push(sound);
}

// Ambil audio frame
function getAudioFrame() {
    const output = Buffer.alloc(FRAME_SIZE);
    let written = 0;

    while (written < FRAME_SIZE && audioQueue.length) {
        const current = audioQueue[0];

        const length = Math.min(
            current.length - audioOffset,
            FRAME_SIZE - written
        );

        current.copy(
            output,
            written,
            audioOffset,
            audioOffset + length
        );

        written += length;
        audioOffset += length;

        if (audioOffset >= current.length) {
            audioQueue.shift();
            audioOffset = 0;
        }
    }

    return output;
}

const live = new TikTokLiveConnection(USERNAME, {
    processInitialData: false,
    enableExtendedGiftInfo: true
});

live.on(ControlEvent.ERROR, error => {
    console.error("[TIKTOK ERROR]", error);
});

live.on(WebcastEvent.FOLLOW, data => {
    playSound();
});

live.on(WebcastEvent.GIFT, data => {
    const giftType = Number(data.giftDetails?.giftType ?? data.giftType);

    if (giftType === 1 && !data.repeatEnd) return;

    playSound();
});

const form = new FormData();

form.append("title", "Lagi Capek....");
form.append("device_platform", "win32");
form.append("category", "");
form.append("audience_type", "0");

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

const args = [
    "-hide_banner",
    "-loglevel", "warning",

    "-thread_queue_size", "512",
    "-stream_loop", "-1",
    "-re",
    "-i", "videos.mp4",

    "-thread_queue_size", "512",
    "-f", "s16le",
    "-ar", "44100",
    "-ac", "2",
    "-i", "pipe:3",

    "-map", "0:v:0",
    "-map", "1:a:0",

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

async function audioPump(child) {
    const input = child.stdio[3];

    while (!stopping && ffmpegProcess === child && !input.destroyed) {
        if (!input.write(getAudioFrame())) {
            await Promise.race([
                once(input, "drain"),
                once(input, "close")
            ]).catch(() => {});
        }

        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

function start() {
    if (stopping || ffmpegProcess) return;

    console.log("[LIVE] Connecting to TikTok...");

    const child = spawn("ffmpeg", args, {
        stdio: ["ignore", "ignore", "pipe", "pipe"]
    });

    ffmpegProcess = child;

    child.stderr.on("data", data => {
        const message = data.toString().trim();
        if (message)
            console.log(`[FFmpeg] ${message}`);
    });

    child.once("error", error => {
        console.error("[FFmpeg ERROR]", error.message);
    });

    audioPump(child).catch(error => {
        if (!stopping)
            console.error("[AUDIO]", error.message);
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

    console.log("[LIVE] Stopping...");

    clearTimeout(reconnectTimer);

    try {
        await live.disconnect();
    } catch {}

    if (ffmpegProcess) {
        ffmpegProcess.kill("SIGTERM");
    }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

const state = await live.connect();
console.log("[TIKTOK] Connected:", state.roomId);

start();
