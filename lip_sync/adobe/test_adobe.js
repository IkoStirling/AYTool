const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { loadBundle, verifyWav, matchingReplacement } = require("./bundle.js");

const bridge = fs.readFileSync(path.join(__dirname, "bridge.jsx"), "utf8");
const ticksPerSecond = 254016000000;
const time = ticks => ({ ticks: String(ticks) });

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ay-adobe-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const pcm = Buffer.alloc(6);
    pcm.writeInt16LE(146, 2);
    pcm.writeInt16LE(295, 4);
    function wav(filename, samples) {
        const data = Buffer.alloc(44 + samples.length);
        data.write("RIFF");
        data.writeUInt32LE(data.length - 8, 4);
        data.write("WAVEfmt ", 8);
        data.writeUInt32LE(16, 16);
        data.writeUInt16LE(1, 20);
        data.writeUInt16LE(1, 22);
        data.writeUInt32LE(24, 24);
        data.writeUInt32LE(48, 28);
        data.writeUInt16LE(2, 32);
        data.writeUInt16LE(16, 34);
        data.write("data", 36);
        data.writeUInt32LE(samples.length, 40);
        samples.copy(data, 44);
        fs.writeFileSync(filename, data);
    }
    const png = Buffer.from(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
        "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082", "hex");
    fs.mkdirSync(path.join(root, "frames"));
    for (const file of ["closed.png", "open.png", "frames/frame_00000000.png", "frames/frame_00000001.png"]) {
        fs.writeFileSync(path.join(root, file), png);
    }
    const source = path.join(root, "source.wav");
    wav(source, pcm);
    wav(path.join(root, "dialogue.wav"), pcm.subarray(2));
    const manifest = path.join(root, "lip-sync.json");
    const data = {
        format: "AliyatLipSyncTrack", schemaVersion: 1, timeUnit: "us",
        canvas: [1, 1], anchor: [0, 0], fps: { numerator: 24, denominator: 1 },
        frameCount: 2, durationUs: 83334, restMouthId: "closed",
        audio: { path: "dialogue.wav", sampleRate: 24, channels: 1, sourceStartFrame: 1,
            sourceFrameCount: 2, pcmSha256: createHash("sha256").update(pcm.subarray(2)).digest("hex") },
        media: { pngPattern: "frames/frame_%08d.png" },
        mouths: { closed: { path: "closed.png", pivot: [0, 0] }, open: { path: "open.png", pivot: [0, 0] } },
        intervals: [
            { startUs: 0, endUs: 1000, mouthId: "closed" },
            { startUs: 1000, endUs: 3000, mouthId: "closed" },
            { startUs: 3000, endUs: 80000, mouthId: "open" },
            { startUs: 80000, endUs: 83334, mouthId: "closed" }
        ]
    };
    const save = () => fs.writeFileSync(manifest, JSON.stringify(data));
    save();
    return { root, source, data, manifest, save };
}

test("Premiere checks exact cropped source PCM, frame count and relink compatibility", t => {
    const { source, data, manifest, save } = fixture(t);
    const packet = loadBundle(manifest, true);
    verifyWav(source, packet.audio, packet.audio.sourceStartFrame);
    assert.throws(() => verifyWav(source, packet.audio, 0), /音频|对白/);
    assert.equal(matchingReplacement(packet, packet), true);
    assert.equal(matchingReplacement(packet, { ...packet, canvas: [2, 2] }), false);
    assert.equal(matchingReplacement(packet, { ...packet, audio: { ...packet.audio, sourceStartFrame: 0 } }), false);
    fs.unlinkSync(packet.firstFrame.replace(/0\.png$/, "1.png"));
    assert.throws(() => loadBundle(manifest, true), /缺帧/);
    data.audio.path = "../dialogue.wav";
    save();
    assert.throws(() => loadBundle(manifest, false), /路径/);
});

test("bundles reject appended dialogue samples while the original WAV may contain a larger region", t => {
    const { root, source, manifest } = fixture(t);
    const packet = loadBundle(manifest, false);
    verifyWav(source, packet.audio, packet.audio.sourceStartFrame);
    const filename = path.join(root, "dialogue.wav");
    const wav = Buffer.concat([fs.readFileSync(filename), Buffer.from([23, 0])]);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.writeUInt32LE(wav.length - 44, 40);
    fs.writeFileSync(filename, wav);
    assert.throws(() => loadBundle(manifest, false), /对白/);
});

test("Premiere detects an invalid middle PNG before import", t => {
    const { root, data, manifest, save } = fixture(t);
    data.fps.numerator = 36;
    data.frameCount = 3;
    const frames = path.join(root, "frames");
    const middle = path.join(frames, "frame_00000001.png");
    const png = fs.readFileSync(middle);
    fs.writeFileSync(path.join(frames, "frame_00000002.png"), png);
    png.writeUInt32BE(3, 16);
    fs.writeFileSync(middle, png);
    save();
    assert.throws(() => loadBundle(manifest, true), /frame_00000001\.png/);
});

test("After Effects resolves holds to exported sample frames", t => {
    const { data, manifest, save } = fixture(t);
    assert.deepEqual(loadBundle(manifest, false).cues, [[0, 0], [1, 1]]);
    data.intervals[1].mouthId = "open";
    data.intervals[2].mouthId = "closed";
    save();
    assert.deepEqual(loadBundle(manifest, false).cues, [[0, 0]]);
    data.intervals[1].startUs++;
    save();
    assert.throws(() => loadBundle(manifest, false), /空隙/);
});

test("After Effects builds the mouth library and editable hold keys", t => {
    const packet = loadBundle(fixture(t).manifest, false);
    const keys = new Map([[0, {}], [2, {}]]);
    const remap = {
        get numKeys() { return keys.size; },
        removeKey(index) {
            assert.ok(keys.size > 1, "After Effects disables time remapping after the last key is removed");
            keys.delete([...keys.keys()][index - 1]);
        },
        setValueAtTime(when, value) { keys.set(when, { value }); },
        setInterpolationTypeAtKey(index, enter, exit) {
            keys.get([...keys.keys()][index - 1]).interpolation = [enter, exit];
        }
    };
    const compositions = [];
    const project = {
        importFile(options) { return { file: options.file }; },
        items: {
            addFolder: name => ({ name }),
            addComp(name, width, height, aspect, duration, fps) {
                const stack = [];
                const comp = {
                    name, width, height, aspect, duration, frameDuration: 1 / fps,
                    layers: {
                        add(source) {
                            const transform = {};
                            const layer = { source, transform, property(key) {
                                if (key === "ADBE Time Remapping") return remap;
                                assert.equal(key, "ADBE Transform Group");
                                return { property: id => ({ setValue: value => { transform[id] = value; } }) };
                            } };
                            stack.unshift(layer);
                            return layer;
                        }
                    },
                    stack,
                    openInViewer() { this.opened = true; }
                };
                compositions.push(comp);
                return comp;
            }
        }
    };
    let undoGroups = 0;
    const context = vm.createContext({
        File: function (file) { return { file }; },
        ImportOptions: function ({ file }) { this.file = file; },
        KeyframeInterpolationType: { HOLD: 1 },
        app: { project, beginUndoGroup() { undoGroups++; }, endUndoGroup() { undoGroups--; } }
    });
    vm.runInContext(bridge, context);
    assert.match(context.AliyatLipSync.dispatch("makeComp", [packet]), /^ok\|.*\|2$/);
    const [poses, timeline] = compositions;
    assert.equal(timeline.stack[0].source, poses);
    assert.equal(timeline.stack[1].source.file, packet.wav);
    assert.equal(timeline.stack[0].outPoint, 2 / 24);
    assert.equal(timeline.opened, true);
    assert.deepEqual(poses.stack.map(pose => [pose.name, pose.inPoint, pose.outPoint]),
        [["open", 1 / 24, 2 / 24], ["closed", 0, 1 / 24]]);
    assert.deepEqual(poses.stack[1].transform["ADBE Position"], packet.anchor);
    assert.deepEqual([...keys], [
        [0, { value: 0, interpolation: [1, 1] }],
        [1 / 24, { value: 1 / 24, interpolation: [1, 1] }]
    ]);
    assert.equal(undoGroups, 0);
});

function premiere(bundle) {
    const context = vm.createContext({
        File: function (file) { this.fsName = path.resolve(file); },
        Time: function () { this.ticks = "0"; },
        Folder: { fs: "Windows" }, ProjectItemType: { BIN: 2 }
    });
    vm.runInContext(bridge, context);
    const list = (count, entries = []) => Object.defineProperty(entries, count, { get() { return this.length; } });
    function bin(name, parent) {
        const entry = { name, type: 2, children: list("numItems"),
            treePath: (parent ? parent.treePath : "") + "/" + name,
            createBin(label) { const child = bin(label, this); this.children.push(child); return child; },
            deleteBin() { parent.children.splice(parent.children.indexOf(this), 1); }
        };
        return entry;
    }
    const frame = ticksPerSecond * bundle.fps.denominator / bundle.fps.numerator;
    const duration = frame * bundle.frameCount;
    const sourceIn = Math.round(bundle.audio.sourceStartFrame * ticksPerSecond / bundle.audio.sampleRate);
    const sourceEnd = Math.round((bundle.audio.sourceStartFrame + bundle.audio.sourceFrameCount) *
        ticksPerSecond / bundle.audio.sampleRate);
    const dialogue = { mediaType: "Audio", nodeId: "dialogue", start: time(5 * frame), end: time(10 * frame),
        inPoint: time(Math.max(0, sourceIn - frame)), outPoint: time(sourceEnd),
        getSpeed: () => 1, isSpeedReversed: () => false,
        projectItem: { nodeId: "wav", getMediaPath: () => bundle.wav }
    };
    const track = { id: 17, name: "V2", clips: list("numItems"), isLocked: () => false,
        overwriteClip(item, seconds) {
            const start = Math.round(seconds * ticksPerSecond);
            this.clips.push({
                mediaType: "Video", nodeId: "overlay", projectItem: item, start: time(start),
                end: time(start + duration - frame), inPoint: time(0), outPoint: time(duration)
            });
        }
    };
    const sequence = { sequenceID: "seq", timebase: String(frame), videoTracks: list("numTracks", [track]),
        audioTracks: list("numTracks"), chosen: [dialogue], getSelection() { return this.chosen; } };
    const root = bin("project");
    const project = { rootItem: root, documentID: "project", activeSequence: sequence,
        sequences: list("numSequences", [sequence]),
        importFiles(files, suppress, target, numbered) {
            assert.equal(numbered, true);
            assert.equal(suppress, true);
            assert.equal(files[0], bundle.firstFrame);
            let media = files[0], rate = 0;
            const item = { nodeId: "sequence-item", get treePath() { return target.treePath + "/" + this.name; },
                getMediaPath: () => media, canChangeMediaPath: () => true,
                changeMediaPath: file => { media = file; rate = 0; },
                getInPoint: () => time(0),
                getOutPoint: () => time(media.includes("still") ? frame : duration),
                setOverrideFrameRate: nextRate => { rate = nextRate; },
                getFootageInterpretation: () => ({ frameRate: rate })
            };
            target.children.push(item);
            return true;
        }
    };
    context.app = { project, isDocumentOpen: () => true };
    const call = (command, ...args) => context.AliyatLipSync.dispatch(command, args).split("|").map(decodeURIComponent);
    return { call, project, sequence, track, dialogue, root, frame };
}

test("Premiere positions a cropped 29.97 fps bundle, guards the track and rolls back a failed relink", () => {
    const bundle = { name: "take", firstFrame: "take/frames/frame_00000000.png", wav: "dialogue.wav",
        fps: { numerator: 30000, denominator: 1001 }, frameCount: 59,
        audio: { sourceStartFrame: 88200, sourceFrameCount: 86500, sampleRate: 44100 }
    };
    const { call, project, dialogue, sequence, track, root, frame } = premiere(bundle);
    const [, token] = call("dialogue");
    assert.deepEqual(call("tracks"), ["ok", "project/seq", "17", "V2"]);
    const earlierTrack = { id: 31, name: "Another track", clips: { numItems: 0 } };
    sequence.videoTracks.unshift(earlierTrack);
    const originalPath = dialogue.projectItem.getMediaPath;
    dialogue.projectItem.getMediaPath = () => "different.wav";
    assert.match(call("insert", bundle, token, "17")[1], /changed/);
    dialogue.projectItem.getMediaPath = originalPath;
    assert.match(call("insert", bundle, token, "99")[1], /refresh/i);
    const existingClip = { start: time(7 * frame), end: time(8 * frame) };
    const originalImport = project.importFiles;
    project.importFiles = function (...args) {
        const imported = originalImport.apply(this, args);
        track.clips.push(existingClip);
        return imported;
    };
    assert.match(call("insert", bundle, token, "17")[1], /empty range/);
    assert.equal(root.children[0].children.length, 0);
    assert.deepEqual([...track.clips], [existingClip]);
    track.clips.pop();
    project.importFiles = originalImport;
    assert.equal(call("insert", bundle, token, "17")[0], "ok");
    assert.equal(track.clips[0].start.ticks, String(6 * frame));
    assert.equal(track.clips[0].end.ticks, String(65 * frame));
    assert.match(call("insert", bundle, token, "17")[1], /empty range/);
    assert.equal(root.children[0].children.length, 1);
    dialogue.inPoint = time(0);
    assert.match(call("insert", bundle, token, "17")[1], /changed/);
    const overlay = track.clips[0];
    overlay.inPoint = time(frame);
    overlay.end = time(64 * frame);
    sequence.chosen = [overlay];
    const [, oldToken, oldPath] = call("replacement");
    sequence.videoTracks.push(track);
    assert.match(call("replace", { ...bundle, firstFrame: "new.png" }, oldToken, oldPath)[1], /more than one/);
    sequence.videoTracks.pop();
    assert.match(call("replace", { ...bundle, firstFrame: "still.png" }, oldToken, oldPath)[1], /duration/);
    assert.equal(overlay.projectItem.getMediaPath(), oldPath);
    assert.equal(call("replace", { ...bundle, firstFrame: "updated.png" }, oldToken, oldPath)[0], "ok");
    assert.equal(overlay.inPoint.ticks, String(frame));
    assert.equal(overlay.end.ticks, String(64 * frame));
    assert.equal(overlay.projectItem.getMediaPath(), "updated.png");
});
