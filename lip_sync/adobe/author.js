"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { asset, inspectWav, loadBundle } = require("./bundle.js");

const microseconds = 1000000;
const ticksPerSecond = 254016000000;
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;

function requireValue(value, message) {
    if (!value) throw new Error(message);
}

function read(filename) {
    return parse(fs.readFileSync(filename));
}

function parse(content) {
    return JSON.parse(content.toString("utf8").replace(/^\uFEFF/, ""));
}

function digest(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}

function pngSize(filename) {
    const fd = fs.openSync(filename, "r");
    try {
        const header = Buffer.alloc(24);
        requireValue(fs.readSync(fd, header, 0, 24, 0) === 24 &&
            header.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452",
        "请选择有效的 PNG 嘴图。");
        const size = [header.readUInt32BE(16), header.readUInt32BE(20)];
        requireValue(size.every(n => n > 0 && n <= 8192), "嘴图尺寸必须在 1 到 8192 像素之间。");
        return size;
    } finally {
        fs.closeSync(fd);
    }
}

function seconds(value) {
    const text = String(value).trim();
    const amount = Number(text);
    requireValue(/^\d+(?:\.\d{1,6})?$/.test(text) && Number.isFinite(amount),
        "时间请用秒，最多输入六位小数。");
    return amount;
}

function fpsForTicks(value) {
    let a = ticksPerSecond, b = Number(value);
    requireValue(Number.isSafeInteger(b) && b > 0, "宿主没有返回有效的帧率。");
    const ticks = b;
    while (b) [a, b] = [b, a % b];
    return ticks === a ? String(ticksPerSecond / a) : (ticksPerSecond / a) + "/" + (ticks / a);
}

function relativeFile(root, file) {
    return path.relative(root, file).split(path.sep).join("/");
}

function persistAsset(root, source, suffix) {
    const file = fs.realpathSync(source);
    requireValue(fs.statSync(file).isFile() && path.extname(file).toLowerCase() === suffix,
        "素材文件类型不正确。");
    const relative = relativeFile(root, file);
    if (relative && relative !== ".." && !relative.startsWith("../") && !path.isAbsolute(relative)) return relative;
    const directory = path.join(root, "assets");
    fs.mkdirSync(directory, { recursive: true });
    requireValue(fs.realpathSync(directory) === directory, "项目 assets 文件夹需位于项目内。");
    const copy = path.join(directory, "." + crypto.randomBytes(12).toString("hex") + suffix);
    fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
    try {
        const hash = crypto.createHash("sha256");
        const fd = fs.openSync(copy, "r");
        try {
            const buffer = Buffer.allocUnsafe(65536);
            let count;
            while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, count));
        } finally {
            fs.closeSync(fd);
        }
        const destination = path.join(directory, hash.digest("hex") + suffix);
        if (!fs.existsSync(destination)) fs.renameSync(copy, destination);
        requireValue(fs.realpathSync(destination) === destination, "项目内的素材文件不可指向外部。");
        return relativeFile(root, destination);
    } finally {
        if (fs.existsSync(copy)) fs.unlinkSync(copy);
    }
}

function openProject(filename) {
    const file = fs.realpathSync(filename);
    const root = path.dirname(file);
    const contents = fs.readFileSync(file);
    const data = parse(contents);
    requireValue(data && data.format === "AliyatLipSyncProject" && data.schemaVersion === 1 &&
        data.audio && data.mouths && Array.isArray(data.canvas) && Array.isArray(data.anchor),
        "请选择 Aliyat 口型项目。");
    const source = asset(root, data.audio.path, ".wav");
    const info = inspectWav(source);
    const start = data.audio.sourceStartFrame || 0;
    const end = data.audio.sourceFrameCount == null ? info.frameCount : start + data.audio.sourceFrameCount;
    const adobe = data.adobe || {};
    return { file, revision: digest(contents), draft: {
        audio: source, audioName: adobe.audioName || path.basename(source),
        start: (start / info.sampleRate).toFixed(6), end: (end / info.sampleRate).toFixed(6),
        canvas: data.canvas, anchor: data.anchor, rest: data.restMouthId,
        mouths: Object.entries(data.mouths).map(([id, mouth]) => ({
            id, file: asset(root, mouth.path, ".png"), pivot: mouth.pivot,
            name: adobe.mouthNames?.[id] || path.basename(mouth.path),
            labels: adobe.labels?.[id] ?? (/^[A-HX]$/.test(id) ? id : "")
        })),
        overrides: (data.overrides || []).map(row => ({
            mouth: row.mouthId, start: (row.startUs / microseconds).toFixed(6),
            end: (row.endUs / microseconds).toFixed(6)
        })),
        fps: adobe.fps || "24", backend: adobe.backend || "manual",
        reference: adobe.reference ? asset(root, adobe.reference, path.extname(adobe.reference).toLowerCase()) : "",
        referenceName: adobe.referenceName || "",
        transcript: adobe.transcript ? asset(root, adobe.transcript, path.extname(adobe.transcript)) : "",
        dictionary: adobe.dictionary || "", model: adobe.model || "", pretokenized: !!adobe.pretokenized
    }};
}

function saveProject(filename, draft, revision) {
    const root = fs.realpathSync(path.dirname(filename));
    const file = path.join(root, path.basename(filename));
    const current = fs.existsSync(file) ? digest(fs.readFileSync(file)) : null;
    requireValue(current === revision, "项目已存在或在其他位置修改过。请打开项目后重试。");
    requireValue(draft.audio && draft.mouths.length && draft.mouths.length <= 32,
        "请添加对白 WAV 和 1 到 32 张嘴图。");
    const info = inspectWav(draft.audio);
    const start = Math.round(seconds(draft.start) * info.sampleRate);
    const end = draft.end === "" ? info.frameCount : Math.round(seconds(draft.end) * info.sampleRate);
    requireValue(start < end && end <= info.frameCount, "对白源入点、出点必须位于 WAV 内。");
    const bounded = (pair, min) => pair.every(value => Number.isInteger(value) && value >= min && value <= 8192);
    requireValue(bounded(draft.canvas, 1) && bounded(draft.anchor, -8192), "请输入有效的画布和锚点。");
    const ids = draft.mouths.map(mouth => mouth.id);
    requireValue(new Set(ids).size === ids.length && ids.every(id => id && idPattern.test(id)) &&
        ids.includes(draft.rest), "嘴型 ID 须唯一，且要选定默认嘴型。");
    for (const mouth of draft.mouths) {
        pngSize(mouth.file);
        requireValue(bounded(mouth.pivot, -8192), "请输入有效的嘴图定位点。");
    }
    const overrides = draft.overrides.map(row => ({
        startUs: Math.round(seconds(row.start) * microseconds),
        endUs: Math.round(seconds(row.end) * microseconds), mouthId: row.mouth
    })).sort((left, right) => left.startUs - right.startUs);
    const duration = Math.ceil((end - start) * microseconds / info.sampleRate);
    requireValue(overrides.every((row, index) => ids.includes(row.mouthId) &&
        row.endUs > row.startUs && row.endUs <= duration &&
        (!index || row.startUs >= overrides[index - 1].endUs)), "手修区间须在对白范围内且互不重叠。");
    const [numerator, denominator = 1] = draft.fps.split("/").map(Number);
    requireValue(/^\d{1,9}(\/\d{1,9})?$/.test(draft.fps) && numerator >= denominator &&
        denominator > 0 && numerator / denominator <= 120 && ["manual", "rhubarb", "mfa"].includes(draft.backend),
        "帧率请填写整数或分数，例如 24 或 30000/1001。");
    const mouths = Object.fromEntries(draft.mouths.map(mouth => [mouth.id, {
        path: persistAsset(root, mouth.file, ".png"), pivot: mouth.pivot
    }]));
    const data = {
        format: "AliyatLipSyncProject", schemaVersion: 1,
        audio: { path: persistAsset(root, draft.audio, ".wav"), sourceStartFrame: start,
            sourceFrameCount: end - start },
        canvas: draft.canvas, anchor: draft.anchor, restMouthId: draft.rest, mouths, overrides,
        adobe: { fps: draft.fps, audioName: draft.audioName, backend: draft.backend,
            mouthNames: Object.fromEntries(draft.mouths.map(mouth => [mouth.id, mouth.name])),
            labels: Object.fromEntries(draft.mouths.map(mouth => [mouth.id, mouth.labels])),
            reference: draft.reference ? persistAsset(root, draft.reference, path.extname(draft.reference).toLowerCase()) : "",
            referenceName: draft.referenceName || "",
            transcript: draft.transcript ? persistAsset(root, draft.transcript, path.extname(draft.transcript).toLowerCase()) : "",
            dictionary: draft.dictionary, model: draft.model, pretokenized: draft.pretokenized }
    };
    const temp = file + "." + crypto.randomBytes(12).toString("hex") + ".tmp";
    try {
        fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
        requireValue((fs.existsSync(file) ? digest(fs.readFileSync(file)) : null) === revision,
            "项目在其他位置修改过。请重新打开后重试。");
        fs.renameSync(temp, file);
    } finally {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    return openProject(file);
}

function runPython(python, args) {
    const embedded = path.join(__dirname, "engine", "lip_sync.py");
    const cli = fs.existsSync(embedded) ? embedded : path.join(__dirname, "..", "lip_sync.py");
    return new Promise((resolve, reject) => {
        const job = spawn(python || "python", ["-B", cli, ...args],
            { cwd: path.dirname(cli), windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" } });
        let output = "";
        for (const channel of [job.stdout, job.stderr]) channel.on("data", data => {
            output = (output + data).slice(-16000);
        });
        job.on("error", error => reject(new Error("无法启动 Python。请在分析工具中指定 Python 3.11+。\n" + error.message)));
        job.on("close", code => code === 0 ? resolve() : reject(new Error(output.trim() || "口型工具运行失败。")));
    });
}

async function buildProject(file, tools, premiere, analyzeOnly, progress, revision) {
    const contents = fs.readFileSync(file);
    requireValue(revision === undefined || digest(contents) === revision,
        "项目在其他位置修改过。请重新打开后重试。");
    const project = parse(contents);
    const options = project.adobe;
    const root = path.dirname(file);
    const directory = path.join(root, ".aliyat-lip-sync");
    fs.mkdirSync(directory, { recursive: true });
    requireValue(fs.realpathSync(directory) === directory, "生成目录需位于项目内。");
    const job = fs.mkdtempSync(path.join(directory, "take-"));
    // The engine resolves assets relative to the manifest rather than the process directory.
    const snapshot = path.join(root, "." + path.basename(job) + ".json");
    fs.writeFileSync(snapshot, JSON.stringify(project), { flag: "wx" });
    try {
        let analysis;
        if (options.backend !== "manual") {
            const mapping = Object.create(null);
            for (const [key, labels] of Object.entries(options.labels)) {
                for (const label of labels.split(/[\s,，]+/).filter(Boolean)) {
                    requireValue(!mapping[label] || mapping[label] === key, "同一发音标签只能映射到一个嘴型：" + label);
                    mapping[label] = key;
                }
            }
            if (options.backend === "rhubarb" && !mapping.X) mapping.X = project.restMouthId;
            requireValue(Object.keys(mapping).length, "请为嘴图填写发音标签。");
            const transcript = options.transcript ? path.join(root, options.transcript) : "";
            const wav = fs.statSync(path.join(root, project.audio.path));
            const key = digest(JSON.stringify([project.audio, wav.size, wav.mtimeMs, mapping, project.restMouthId,
                options.backend, transcript && digest(fs.readFileSync(transcript)), options.dictionary,
                options.model, options.pretokenized, tools[options.backend]]));
            analysis = path.join(directory, key + ".json");
            if (!fs.existsSync(analysis) || analyzeOnly) {
                progress("正在分析对白…");
                const mappingFile = path.join(job, "mapping.json");
                const output = path.join(job, "analysis.json");
                fs.writeFileSync(mappingFile, JSON.stringify(mapping));
                const args = ["analyze", "--project", snapshot, "--backend", options.backend,
                    "--mapping", mappingFile, "--out", output];
                if (transcript) args.push("--transcript", transcript);
                if (tools[options.backend]) args.push("--executable", tools[options.backend]);
                if (options.backend === "mfa") {
                    requireValue(transcript && options.dictionary && options.model, "MFA 需要台词、词典及声学模型。");
                    const resource = value => /[\\/]/.test(value) ? path.resolve(root, value) : value;
                    args.push("--dictionary", resource(options.dictionary), "--acoustic-model", resource(options.model));
                    if (options.pretokenized) args.push("--mfa-pretokenized");
                }
                await runPython(tools.python, args);
                fs.renameSync(output, analysis);
            }
        }
        if (analyzeOnly) {
            requireValue(analysis, "选择 Rhubarb 或 MFA 后即可分析。");
            return read(analysis);
        }
        progress("正在生成嘴层…");
        const output = path.join(job, path.basename(root) || "Lip Sync");
        const args = ["export", "--project", snapshot, "--out", output, "--fps", options.fps,
            "--format", premiere ? "png" : "json"];
        if (analysis) args.push("--analysis", analysis);
        await runPython(tools.python, args);
        return loadBundle(path.join(output, "lip-sync.json"), premiere);
    } finally {
        fs.unlinkSync(snapshot);
    }
}

module.exports = { buildProject, fpsForTicks, openProject, pngSize, saveProject };
