"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function requireValue(condition, message) {
    if (!condition) throw new Error(message);
}

function integer(value, minimum, maximum = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function ceilRatio(numerator, denominator) {
    return Number((numerator + denominator - 1n) / denominator);
}

function asset(root, relative, suffix) {
    requireValue(typeof relative === "string" && !/[\\:]/.test(relative) &&
        !relative.split("/").some(part => !part || part === "." || part === "..") &&
        path.extname(relative).toLowerCase() === suffix, "交换包有无效的素材路径。");
    const resolved = fs.realpathSync(path.join(root, relative));
    const child = path.relative(root, resolved);
    requireValue(child && child !== ".." && !child.startsWith(".." + path.sep) &&
        !path.isAbsolute(child) && fs.statSync(resolved).isFile(), "素材必须位于交换包文件夹内。");
    return resolved;
}

function point(value, min, max) {
    return Array.isArray(value) && value.length === 2 &&
        value.every(coordinate => integer(coordinate, min, max));
}

function readAt(fd, count, position) {
    const buffer = Buffer.alloc(count);
    requireValue(fs.readSync(fd, buffer, 0, count, position) === count, "素材文件不完整。");
    return buffer;
}

function readWav(fd) {
        const header = readAt(fd, 12, 0);
        const end = header.readUInt32LE(4) + 8;
        requireValue(header.toString("ascii", 0, 4) === "RIFF" &&
            header.toString("ascii", 8, 12) === "WAVE" && end <= fs.fstatSync(fd).size,
        "请选择生成此交换包时使用的 PCM WAV 对白。");
        let layout, dataOffset, dataLength;
        for (let chunk = 12; chunk + 8 <= end;) {
            const block = readAt(fd, 8, chunk);
            const type = block.toString("ascii", 0, 4);
            const size = block.readUInt32LE(4);
            const start = chunk + 8;
            requireValue(start + size <= end, "WAV 的区块长度无效。");
            if (type === "fmt " && size >= 16) layout = readAt(fd, Math.min(size, 40), start);
            if (type === "data") {
                dataOffset = start;
                dataLength = size;
                break;
            }
            chunk = start + size + (size % 2);
        }
        const pcm = layout && (layout.readUInt16LE(0) === 1 ||
            (layout.readUInt16LE(0) === 65534 && layout.length === 40 &&
             layout.readUInt16LE(18) === 16 &&
             layout.subarray(24, 40).toString("hex") === "0100000000001000800000aa00389b71"));
        const channels = layout && layout.readUInt16LE(2);
        const blockBytes = channels * 2;
        const sampleRate = layout && layout.readUInt32LE(4);
        requireValue(pcm && (channels === 1 || channels === 2) && integer(sampleRate, 1, 384000) &&
            layout.readUInt16LE(12) === blockBytes && layout.readUInt16LE(14) === 16 &&
            dataLength > 0 && dataLength % blockBytes === 0,
        "请选择单声道或立体声的 16 位 PCM WAV。");
        return { channels, sampleRate, blockBytes, dataOffset, frameCount: dataLength / blockBytes };
}

function inspectWav(filename) {
    const fd = fs.openSync(filename, "r");
    try {
        return readWav(fd);
    } finally {
        fs.closeSync(fd);
    }
}

function verifyWav(filename, audio, startFrame) {
    const fd = fs.openSync(filename, "r");
    try {
        const wav = readWav(fd);
        const first = startFrame ?? 0;
        const end = first + audio.sourceFrameCount;
        requireValue(wav.channels === audio.channels && wav.sampleRate === audio.sampleRate &&
            end <= wav.frameCount,
        "所选 WAV 的格式或源区间与交换包不匹配。");
        requireValue(startFrame !== undefined || end === wav.frameCount,
            "交换包里的对白 WAV 长度必须与清单一致。");
        const hash = crypto.createHash("sha256");
        let remaining = audio.sourceFrameCount * wav.blockBytes;
        let offset = wav.dataOffset + first * wav.blockBytes;
        while (remaining > 0) {
            const count = Math.min(remaining, 65536);
            hash.update(readAt(fd, count, offset));
            remaining -= count;
            offset += count;
        }
        requireValue(hash.digest("hex") === audio.pcmSha256, "对白内容与此口型交换包不匹配。");
    } finally {
        fs.closeSync(fd);
    }
}

function matchingReplacement(oldPacket, newPacket) {
    return oldPacket.frameCount === newPacket.frameCount &&
        oldPacket.fps.numerator === newPacket.fps.numerator &&
        oldPacket.fps.denominator === newPacket.fps.denominator &&
        oldPacket.canvas.every((value, index) => value === newPacket.canvas[index]) &&
        ["sourceStartFrame", "sourceFrameCount", "sampleRate", "channels", "pcmSha256"]
            .every(field => oldPacket.audio[field] === newPacket.audio[field]);
}

function verifyFrame(file, canvas) {
    const fd = fs.openSync(file, "r");
    try {
        const header = readAt(fd, 26, 0);
        requireValue(header.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
            header.readUInt32BE(8) === 13 &&
            header.toString("ascii", 12, 16) === "IHDR" &&
            header.readUInt32BE(16) === canvas[0] && header.readUInt32BE(20) === canvas[1] &&
            header[24] === 8 && header[25] === 6,
        path.basename(file) + " 必须是与画布一致的 RGBA PNG。");
    } finally {
        fs.closeSync(fd);
    }
}

function loadBundle(manifest, premiere) {
    const filename = fs.realpathSync(manifest);
    requireValue(path.basename(filename).toLowerCase() === "lip-sync.json" &&
        fs.statSync(filename).size <= 64 * 1024 * 1024, "请选择有效的 lip-sync.json。");
    const root = path.dirname(filename);
    const data = JSON.parse(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, ""));
    requireValue(data && data.format === "AliyatLipSyncTrack" && data.schemaVersion === 1 &&
        data.timeUnit === "us", "此面板支持 AliyatLipSyncTrack v1。");
    const audio = data.audio, fps = data.fps;
    requireValue(audio && integer(audio.sourceStartFrame, 0) &&
        integer(audio.sourceFrameCount, 1, 2147483647) &&
        integer(audio.sampleRate, 1, 384000) && [1, 2].includes(audio.channels) &&
        typeof audio.pcmSha256 === "string" && /^[0-9a-f]{64}$/.test(audio.pcmSha256),
    "对白时间或文件摘要无效。");
    requireValue(fps && integer(fps.numerator, 1, 999999999) &&
        integer(fps.denominator, 1, 999999999) && fps.numerator >= fps.denominator &&
        fps.numerator / fps.denominator <= 120 &&
        integer(data.frameCount, 1, 99999999) &&
        data.frameCount === ceilRatio(BigInt(audio.sourceFrameCount) * BigInt(fps.numerator),
                                     BigInt(audio.sampleRate) * BigInt(fps.denominator)) &&
        data.durationUs === ceilRatio(BigInt(audio.sourceFrameCount) * 1000000n, BigInt(audio.sampleRate)),
    "交换包帧率、帧数与对白长度不一致。");
    requireValue(point(data.canvas, 1, 8192) && point(data.anchor, -8192, 8192),
        "交换包画布或嘴部锚点无效。");
    const wav = asset(root, audio.path, ".wav");
    verifyWav(wav, audio);
    const packet = {
        name: path.basename(root), canvas: data.canvas, anchor: data.anchor, audio,
        wav, fps, frameCount: data.frameCount
    };
    if (premiere) {
        requireValue(data.media && data.media.pngPattern === "frames/frame_%08d.png",
            "Premiere 需要带透明 PNG 序列的交换包。");
        const directory = path.join(root, "frames");
        const first = asset(root, "frames/frame_00000000.png", ".png");
        requireValue(path.dirname(first) === directory,
            "透明序列必须位于交换包的 frames 文件夹。");
        const frames = fs.readdirSync(directory, { withFileTypes: true })
            .filter(entry => /^frame_[0-9]{8}\.png$/.test(entry.name));
        requireValue(frames.length === data.frameCount && frames.every(entry =>
            entry.isFile() && Number(entry.name.slice(6, 14)) < data.frameCount),
        "透明 PNG 有缺帧或帧数与交换包不一致。");
        for (const frame of frames) verifyFrame(path.join(directory, frame.name), data.canvas);
        packet.firstFrame = first;
    } else {
        requireValue(data.mouths && Array.isArray(data.intervals), "交换包缺少嘴型素材或时间区间。");
        const ids = Object.keys(data.mouths);
        requireValue(ids.length > 0 && ids.length <= 32 && ids.includes(data.restMouthId),
            "交换包嘴型素材无效。");
        packet.mouths = ids.map(id => {
            const mouth = data.mouths[id];
            requireValue(/^[A-Za-z0-9_-]{1,64}$/.test(id) && mouth && point(mouth.pivot, -8192, 8192),
                "嘴型 ID 或定位点无效。");
            return { id, file: asset(root, mouth.path, ".png"), pivot: mouth.pivot };
        });
        let previous = 0;
        const cues = [];
        for (const interval of data.intervals) {
            requireValue(interval && interval.startUs === previous &&
                integer(interval.endUs, previous + 1, data.durationUs) &&
                ids.includes(interval.mouthId), "嘴型区间存在空隙、重叠或未知素材。");
            previous = interval.endUs;
            const frame = ceilRatio(BigInt(interval.startUs) * BigInt(fps.numerator),
                                    1000000n * BigInt(fps.denominator));
            if (frame >= data.frameCount) continue;
            const cue = [frame, ids.indexOf(interval.mouthId)];
            const last = cues[cues.length - 1];
            if (last && last[0] === frame) cues.pop();
            cues.push(cue);
        }
        requireValue(previous === data.durationUs, "嘴型区间未覆盖完整音频。");
        packet.cues = cues.filter((cue, index) => index === 0 || cue[1] !== cues[index - 1][1]);
    }
    return packet;
}

module.exports = { loadBundle, verifyWav, matchingReplacement, inspectWav, asset };
