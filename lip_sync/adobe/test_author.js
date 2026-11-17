const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { buildProject, fpsForTicks, openProject, pngSize, saveProject } = require("./author.js");
const { inspectWav, verifyWav } = require("./bundle.js");

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ay-author-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directory = path.join(root, "project with spaces");
    fs.mkdirSync(directory);
    const audio = path.join(root, "source.wav");
    const wav = Buffer.alloc(44 + 16000);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    fs.writeFileSync(audio, wav);
    const image = path.join(root, "口型.png");
    fs.writeFileSync(image, Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGO85BG2hYGBgYEJRIAwACGKAih7L3UKAAAAAElFTkSuQmCC", "base64"));
    const draft = {
        audio, audioName: "source.wav", start: "0.125", end: "0.625", canvas: [640, 360],
        anchor: [330, 219], rest: "X", fps: "30000/1001", backend: "manual", transcript: "",
        dictionary: "", model: "", pretokenized: false, reference: image, referenceName: "character.png",
        mouths: [
            { id: "X", name: "rest.png", file: image, pivot: [1, 1], labels: "X" },
            { id: "A", name: "open.png", file: image, pivot: [2, 1], labels: "A" }
        ],
        overrides: [{ start: "0.2", end: "0.4", mouth: "A" }]
    };
    return { root, file: path.join(directory, "project.json"), draft };
}

test("saves portable assets, preserves settings and rejects overwriting a changed project", t => {
    const { root, file, draft } = fixture(t);
    assert.equal(fpsForTicks(8475667200), "30000/1001");
    assert.deepEqual(pngSize(draft.mouths[0].file), [2, 2]);
    assert.equal(inspectWav(draft.audio).frameCount, 8000);
    const session = saveProject(file, draft, null);
    assert.equal(session.draft.audioName, "source.wav");
    assert.equal(session.draft.start, "0.125000");
    assert.equal(session.draft.fps, "30000/1001");
    assert.deepEqual(session.draft.anchor, [330, 219]);
    const saved = JSON.parse(fs.readFileSync(file));
    assert.match(saved.audio.path, /^assets\//);
    assert.equal(saved.audio.sourceStartFrame, 1000);
    assert.equal(saved.audio.sourceFrameCount, 4000);
    assert.equal(saved.mouths.X.path, saved.mouths.A.path);
    const moved = path.join(root, "moved");
    fs.cpSync(path.dirname(file), moved, { recursive: true });
    const reopened = openProject(path.join(moved, "project.json"));
    assert.ok(reopened.draft.audio.startsWith(moved));
    assert.deepEqual(reopened.draft.mouths[1].pivot, [2, 1]);
    assert.equal(reopened.draft.overrides[0].mouth, "A");
    assert.ok(reopened.draft.reference.startsWith(moved));
    assert.equal(reopened.draft.referenceName, "character.png");
    assert.throws(() => saveProject(file, draft, null), /已存在/);
    fs.appendFileSync(file, "\n");
    assert.throws(() => saveProject(file, session.draft, session.revision), /修改过/);
});

test("builds editable AE cues and Premiere frames directly from the saved project", async t => {
    const python = process.env.AY_LIP_SYNC_TEST_PYTHON;
    if (!python) return t.skip("set AY_LIP_SYNC_TEST_PYTHON");
    const { file, draft } = fixture(t);
    const session = saveProject(file, draft, null);
    const ae = await buildProject(file, { python }, false, false, () => {}, session.revision);
    const premiere = await buildProject(file, { python }, true, false, () => {}, session.revision);
    assert.deepEqual(ae.cues, [[0, 0], [6, 1], [12, 0]]);
    assert.equal(premiere.frameCount, 15);
    assert.ok(fs.existsSync(premiere.firstFrame));
    verifyWav(draft.audio, premiere.audio, 1000);
    draft.canvas = [1280, 720];
    const updated = saveProject(file, draft, session.revision);
    await assert.rejects(buildProject(file, { python }, true, false, () => {}, session.revision), /修改过/);
    assert.notEqual(updated.revision, session.revision);
});

test("runs Rhubarb from the Adobe project and reuses analysis after pivot edits", async t => {
    const python = process.env.AY_LIP_SYNC_TEST_PYTHON;
    const rhubarb = process.env.AY_LIP_SYNC_TEST_RHUBARB;
    const speech = process.env.AY_LIP_SYNC_TEST_DIALOGUE;
    if (!python || !rhubarb || !speech) return t.skip("set Python, Rhubarb and speech test paths");
    const { file, draft } = fixture(t);
    draft.audio = speech;
    draft.start = "0";
    draft.end = "";
    draft.backend = "rhubarb";
    draft.mouths[1].labels = "A B C D E F G H";
    const session = saveProject(file, draft, null);
    const report = await buildProject(file, { python, rhubarb }, true, true, () => {}, session.revision);
    assert.ok(report.sourceCues.length > 0);
    const options = { python, rhubarb };
    const stages = [];
    const amended = session.draft;
    amended.mouths[1].pivot = [1, 0];
    const saved = saveProject(file, amended, session.revision);
    await buildProject(file, options, true, false, label => stages.push(label), saved.revision);
    assert.deepEqual(stages, ["正在生成嘴层…"]);
});
