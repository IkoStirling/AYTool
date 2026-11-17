"use strict";

(function () {
    const get = id => document.getElementById(id);
    const status = get("status");
    function message(text, error = false) {
        status.textContent = text;
        status.classList.toggle("error", error);
    }
    const host = window.__adobe_cep__;
    if (!host || !window.cep_node || !window.cep?.fs) {
        get("controls").disabled = true;
        for (const id of ["new", "open-project", "save"]) get(id).disabled = true;
        message("请从 Adobe 的扩展菜单打开此面板。", true);
        return;
    }
    const isPremiere = JSON.parse(host.getHostEnvironment()).appName === "PPRO";
    const requireNode = window.cep_node.require;
    const path = requireNode("path");
    const url = requireNode("url");
    const folder = path.dirname(url.fileURLToPath(window.location.href));
    const reader = requireNode(path.join(folder, "bundle.js"));
    const author = requireNode(path.join(folder, "author.js"));
    const track = get("track");
    const preview = get("preview");
    const context = preview.getContext("2d");
    const imageCache = new Map();
    let previewVersion = 0, drawing, sequenceId = "";
    let busy = false, changed = false, session = null, external = null;
    let analysis = null, analysisPage = 0;

    function empty() {
        return { audio: "", audioName: "", start: "0", end: "", canvas: [1920, 1080], anchor: [960, 540],
            fps: "24", backend: "manual", rest: "", mouths: [], overrides: [], transcript: "",
            dictionary: "", model: "", pretokenized: false, reference: "", referenceName: "" };
    }
    let draft = empty();

    function clearAnalysis() {
        analysis = null;
        get("analysis-info").textContent = "";
        get("analysis-review").hidden = true;
    }

    function useProject() {
        external = null;
        get("bundle-name").textContent = "";
    }

    function edit(invalidateAnalysis = false) {
        changed = true;
        useProject();
        if (invalidateAnalysis) clearAnalysis();
        get("project-name").textContent = (session ? session.file : "未保存项目") + " · 有改动";
    }

    function picker(title, types, { multiple = false, directory = false } = {}) {
        const result = window.cep.fs.showOpenDialog(multiple, directory, title, "", types);
        if (result.err) throw new Error("无法打开文件选择器（" + result.err + "）。");
        return result.data || [];
    }

    function callHost(command, ...args) {
        const literal = JSON.stringify(args).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
        return new Promise((resolve, reject) => {
            host.evalScript("AliyatLipSync.dispatch(" + JSON.stringify(command) + "," + literal + ")", value => {
                try {
                    const [kind, ...pieces] = String(value).split("|");
                    const fields = pieces.map(decodeURIComponent);
                    if (kind !== "ok") throw new Error(fields[0] || value || "Adobe 宿主未响应。");
                    resolve(fields);
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    function perform(work) {
        return async function () {
            if (busy) return;
            busy = true;
            get("controls").disabled = true;
            for (const id of ["new", "open-project", "save"]) get(id).disabled = true;
            try {
                await work();
            } catch (error) {
                message(error.message || String(error), true);
            } finally {
                busy = false;
                get("controls").disabled = false;
                for (const id of ["new", "open-project", "save"]) get(id).disabled = false;
            }
        };
    }

    function element(tag, className) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        return node;
    }

    function control(label, input) {
        const node = element("label");
        node.append(label, input);
        return node;
    }

    function input(value, type, onChange) {
        const field = element("input");
        field.type = type;
        if (type === "number") field.step = "any";
        field.value = value;
        field.oninput = () => {
            onChange(type === "number" ? field.valueAsNumber : field.value);
            edit();
        };
        return field;
    }

    function button(label, action) {
        const node = element("button");
        node.type = "button";
        node.textContent = label;
        node.onclick = perform(action);
        return node;
    }

    function choices(select, value) {
        select.replaceChildren(...draft.mouths.map(mouth => new Option(mouth.id, mouth.id)));
        if (draft.mouths.some(mouth => mouth.id === value)) select.value = value;
    }

    function refreshChoices() {
        choices(get("rest"), draft.rest);
        draft.rest = get("rest").value;
        const selector = get("preview-pose");
        choices(selector, selector.value || draft.rest);
        draw();
    }

    function draw() {
        const version = ++previewVersion;
        const [width, height] = draft.canvas;
        context.clearRect(0, 0, preview.width, preview.height);
        drawing = null;
        if (!(width > 0 && height > 0)) return;
        const scale = Math.min((preview.width - 16) / width, (preview.height - 16) / height);
        const left = (preview.width - width * scale) / 2, top = (preview.height - height * scale) / 2;
        drawing = { left, top, scale };
        const x = left + draft.anchor[0] * scale, y = top + draft.anchor[1] * scale;
        const mouth = draft.mouths.find(pose => pose.id === get("preview-pose").value);
        function previewImage(file) {
            if (!file) return null;
            let image = imageCache.get(file);
            if (!image) {
                image = new Image();
                if (imageCache.size >= 34) imageCache.clear();
                imageCache.set(file, image);
                image.src = url.pathToFileURL(file).href;
            }
            image.onload = paint;
            return image;
        }
        const reference = previewImage(draft.reference);
        const image = previewImage(mouth?.file);
        function paint() {
            if (version !== previewVersion) return;
            context.fillStyle = "#30373d";
            context.fillRect(left, top, width * scale, height * scale);
            context.save();
            context.beginPath();
            context.rect(left, top, width * scale, height * scale);
            context.clip();
            if (reference?.complete && reference.naturalWidth) {
                context.drawImage(reference, left, top, width * scale, height * scale);
            }
            if (image?.complete && image.naturalWidth) context.drawImage(image, x - mouth.pivot[0] * scale,
                y - mouth.pivot[1] * scale, image.naturalWidth * scale, image.naturalHeight * scale);
            context.strokeStyle = "#95e8ce";
            context.beginPath();
            context.moveTo(x - 7, y);
            context.lineTo(x + 7, y);
            context.moveTo(x, y - 7);
            context.lineTo(x, y + 7);
            context.stroke();
            context.restore();
        }
        paint();
    }

    function renderMouths() {
        const list = get("mouths");
        list.replaceChildren();
        for (const mouth of draft.mouths) {
            const row = element("article", "mouth");
            const heading = element("div", "mouth-head");
            const thumb = element("img");
            thumb.alt = "";
            thumb.src = url.pathToFileURL(mouth.file).href;
            thumb.title = mouth.name;
            const id = input(mouth.id, "text", () => {});
            id.oninput = null;
            id.onchange = () => {
                const name = id.value.trim();
                if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || draft.mouths.some(item => item !== mouth && item.id === name)) {
                    id.value = mouth.id;
                    message("嘴型 ID 须唯一，可用英文字母、数字、短横线和下划线。", true);
                    return;
                }
                if (draft.rest === mouth.id) draft.rest = name;
                for (const item of draft.overrides) if (item.mouth === mouth.id) item.mouth = name;
                mouth.id = name;
                edit(true);
                refreshChoices();
                renderOverrides();
            };
            const remove = button("移除", () => {
                if (draft.overrides.some(item => item.mouth === mouth.id)) throw new Error("请先重设引用该嘴型的手修区间。");
                draft.mouths = draft.mouths.filter(item => item !== mouth);
                edit(true);
                renderMouths();
                renderOverrides();
            });
            heading.append(thumb, control("嘴型 ID", id), remove);
            const pivots = element("div", "pair");
            for (const [index, axis] of ["X", "Y"].entries()) {
                pivots.append(control("定位点 " + axis, input(mouth.pivot[index], "number", value => {
                    mouth.pivot[index] = value;
                    draw();
                })));
            }
            const change = button("换图", () => {
                const [file] = picker("选择嘴型 PNG", ["png"]);
                if (!file) return;
                author.pngSize(file);
                mouth.file = file;
                mouth.name = path.basename(file);
                edit();
                renderMouths();
            });
            const filename = element("p", "file");
            filename.textContent = mouth.name;
            const actions = element("div", "mouth-actions");
            actions.append(change, filename);
            row.append(heading, actions, pivots);
            if (draft.backend !== "manual") {
                row.append(control("发音标签（空格或逗号分隔）", input(mouth.labels, "text", value => {
                    mouth.labels = value;
                    clearAnalysis();
                })));
            }
            list.append(row);
        }
        refreshChoices();
    }

    function renderOverrides() {
        const list = get("overrides");
        list.replaceChildren();
        for (const item of draft.overrides) {
            const row = element("article", "override");
            const time = element("div", "pair");
            time.append(control("开始秒", input(item.start, "text", value => { item.start = value; })),
                control("结束秒", input(item.end, "text", value => { item.end = value; })));
            const selector = element("select");
            choices(selector, item.mouth);
            selector.onchange = () => { item.mouth = selector.value; edit(); };
            const actions = element("div", "bar");
            actions.append(control("嘴型", selector), button("移除", () => {
                draft.overrides = draft.overrides.filter(row => row !== item);
                edit();
                renderOverrides();
            }));
            row.append(time, actions);
            list.append(row);
        }
    }

    function render() {
        const fields = { "source-in": draft.start, "source-out": draft.end, width: draft.canvas[0],
            height: draft.canvas[1], "anchor-x": draft.anchor[0], "anchor-y": draft.anchor[1],
            fps: draft.fps, backend: draft.backend, dictionary: draft.dictionary, model: draft.model };
        for (const [id, value] of Object.entries(fields)) get(id).value = value;
        get("pretokenized").checked = draft.pretokenized;
        get("project-name").textContent = (session ? session.file : "未保存项目") + (changed ? " · 有改动" : "");
        get("audio-name").textContent = draft.audioName || "请选择对白";
        get("audio-name").title = draft.audio;
        get("transcript-name").textContent = draft.transcript ? path.basename(draft.transcript) : "未选择台词";
        get("reference-name").textContent = draft.reference ? draft.referenceName || path.basename(draft.reference) : "";
        get("analyzer").hidden = draft.backend === "manual";
        get("mfa").hidden = draft.backend !== "mfa";
        renderMouths();
        renderOverrides();
    }

    const toolFields = { python: "python", rhubarb: "rhubarb", mfa: "mfa-path" };
    const toolKey = "aliyat-lip-sync-tools";
    function tools() {
        return Object.fromEntries(Object.entries(toolFields).map(([tool, id]) => [tool, get(id).value.trim()]));
    }
    let saved = {};
    try { saved = JSON.parse(window.localStorage.getItem(toolKey)) || {}; } catch (_) { /* Defaults apply. */ }
    for (const [tool, id] of Object.entries(toolFields)) {
        get(id).value = saved[tool] || "";
        get(id).onchange = () => window.localStorage.setItem(toolKey, JSON.stringify(tools()));
    }
    for (const browse of document.querySelectorAll("[data-tool]")) {
        browse.onclick = perform(() => {
            const [file] = picker("选择工具程序", ["exe"]);
            if (file) {
                get(browse.dataset.tool).value = file;
                window.localStorage.setItem(toolKey, JSON.stringify(tools()));
            }
        });
    }
    function confirmDiscard() {
        return !changed || window.confirm("放弃尚未保存的项目改动？");
    }
    get("new").onclick = perform(() => {
        if (!confirmDiscard()) return;
        session = external = null;
        draft = empty();
        changed = false;
        clearAnalysis();
        get("bundle-name").textContent = "";
        render();
        message("请添加对白和嘴图。");
    });
    get("open-project").onclick = perform(() => {
        const [file] = picker("打开口型项目", ["json"]);
        if (!file || !confirmDiscard()) return;
        session = author.openProject(file);
        draft = session.draft;
        changed = false;
        external = null;
        clearAnalysis();
        get("bundle-name").textContent = "";
        render();
        message("已打开口型项目。");
    });

    function persist() {
        if (session && !changed) return session.file;
        let file = session?.file;
        if (!file) {
            const [directory] = picker("选择新口型项目文件夹", [], { directory: true });
            if (!directory) return null;
            file = path.join(directory, "project.json");
        }
        session = author.saveProject(file, draft, session?.revision ?? null);
        draft = session.draft;
        changed = false;
        render();
        return session.file;
    }
    get("save").onclick = perform(() => {
        if (persist()) {
            useProject();
            message("项目已保存。");
        }
    });
    function selectedDialogue() {
        return callHost(isPremiere ? "dialogue" : "aeDialogue");
    }
    get("use-dialogue").onclick = perform(async () => {
        const [, file, , start, end, timebase, width, height] = await selectedDialogue();
        const info = reader.inspectWav(file);
        const fps = author.fpsForTicks(timebase);
        draft.audio = file;
        draft.audioName = path.basename(file);
        const clipTime = (value, limit) => (Math.min(limit, Math.round(Number(value) * info.sampleRate)) /
            info.sampleRate).toFixed(6);
        draft.start = clipTime(start, info.frameCount - 1);
        draft.end = clipTime(end, info.frameCount);
        draft.fps = fps;
        if (Number(width) > 0 && Number(height) > 0) {
            const size = [Number(width), Number(height)];
            if (draft.canvas.some((value, index) => value !== size[index]) && !draft.mouths.length) {
                draft.anchor = size.map(value => Math.floor(value / 2));
            }
            draft.canvas = size;
        }
        edit(true);
        render();
        message("已采用所选对白和序列设置。");
    });
    get("choose-wav").onclick = perform(() => {
        const [file] = picker("选择 PCM WAV 对白", ["wav"]);
        if (!file) return;
        reader.inspectWav(file);
        draft.audio = file;
        draft.audioName = path.basename(file);
        draft.start = "0";
        draft.end = "";
        edit(true);
        render();
    });

    const bindings = {
        "source-in": value => { draft.start = value; }, "source-out": value => { draft.end = value; },
        width: value => { draft.canvas[0] = Number(value); }, height: value => { draft.canvas[1] = Number(value); },
        "anchor-x": value => { draft.anchor[0] = value === "" ? NaN : Number(value); },
        "anchor-y": value => { draft.anchor[1] = value === "" ? NaN : Number(value); },
        fps: value => { draft.fps = value.trim(); }, dictionary: value => { draft.dictionary = value.trim(); },
        model: value => { draft.model = value.trim(); }
    };
    for (const [id, change] of Object.entries(bindings)) {
        get(id).oninput = () => { change(get(id).value); edit(["source-in", "source-out", "dictionary", "model"].includes(id)); draw(); };
    }
    get("rest").onchange = () => { draft.rest = get("rest").value; edit(true); };
    get("preview-pose").onchange = draw;
    preview.onclick = event => {
        if (busy || !drawing) return;
        const rect = preview.getBoundingClientRect();
        const x = Math.round(((event.clientX - rect.left) * preview.width / rect.width - drawing.left) / drawing.scale);
        const y = Math.round(((event.clientY - rect.top) * preview.height / rect.height - drawing.top) / drawing.scale);
        if (x < 0 || x > draft.canvas[0] || y < 0 || y > draft.canvas[1]) return;
        draft.anchor = [x, y];
        get("anchor-x").value = x;
        get("anchor-y").value = y;
        edit();
        draw();
    };
    get("mouth-add").onclick = perform(() => {
        const files = picker("添加嘴型 PNG", ["png"], { multiple: true });
        if (!files.length) return;
        if (files.length + draft.mouths.length > 32) throw new Error("一个项目最多包含 32 个嘴型。");
        const ids = new Set(draft.mouths.map(mouth => mouth.id));
        const additions = files.map(file => {
            const stem = path.basename(file, path.extname(file));
            const base = stem.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 55) || "mouth";
            let id = base, serial = 2;
            while (ids.has(id)) id = base + "_" + serial++;
            ids.add(id);
            return { id, file, name: path.basename(file), pivot: author.pngSize(file).map(value => Math.floor(value / 2)),
                labels: /^[A-HX]$/i.test(stem) ? stem.toUpperCase() : "" };
        });
        draft.mouths.push(...additions);
        if (!draft.rest) draft.rest = draft.mouths.find(mouth => mouth.labels === "X")?.id || draft.mouths[0].id;
        edit(true);
        renderMouths();
        renderOverrides();
    });
    get("backend").onchange = () => {
        draft.backend = get("backend").value;
        edit(true);
        render();
    };
    get("reference-pick").onclick = perform(() => {
        const [file] = picker("选择参考立绘", ["png", "jpg", "jpeg"]);
        if (!file) return;
        draft.reference = file;
        draft.referenceName = path.basename(file);
        edit();
        render();
    });
    get("reference-clear").onclick = perform(() => {
        draft.reference = draft.referenceName = "";
        edit();
        render();
    });
    get("transcript-pick").onclick = perform(() => {
        const [file] = picker("选择台词", ["txt", "lab"]);
        if (file) { draft.transcript = file; edit(true); render(); }
    });
    get("transcript-clear").onclick = perform(() => { draft.transcript = ""; edit(true); render(); });
    for (const [field, types, label] of [["dictionary", ["dict", "txt"], "词典"], ["model", ["zip"], "模型"]]) {
        get(field + "-pick").onclick = perform(() => {
            const [file] = picker("选择" + label, types);
            if (file) { draft[field] = file; edit(true); render(); }
        });
    }
    get("pretokenized").onchange = () => { draft.pretokenized = get("pretokenized").checked; edit(true); };
    get("override-add").onclick = perform(() => {
        if (!draft.mouths.length) throw new Error("请先添加嘴型 PNG。");
        const last = draft.overrides[draft.overrides.length - 1];
        draft.overrides.push({ start: last?.end || "0", end: "", mouth: draft.rest });
        edit();
        renderOverrides();
    });
    function showAnalysis() {
        const list = get("analysis-cues");
        const pageLength = 20;
        const start = analysisPage * pageLength;
        list.replaceChildren();
        for (const cue of analysis.intervals.slice(start, start + pageLength)) {
            const row = element("div", "bar");
            const first = (cue.startUs / 1000000).toFixed(6);
            const last = (cue.endUs / 1000000).toFixed(6);
            row.append(first + "–" + last + " 秒 · " + cue.mouthId, button("加入手修", () => {
                if (draft.overrides.some(item => Number(item.start) < Number(last) && Number(item.end) > Number(first))) {
                    throw new Error("与已有手修区间重叠，请在下方编辑该区间。");
                }
                draft.overrides.push({ start: first, end: last, mouth: cue.mouthId });
                get("preview-pose").value = cue.mouthId;
                draw();
                edit();
                renderOverrides();
            }));
            list.append(row);
        }
        const total = Math.max(1, Math.ceil(analysis.intervals.length / pageLength));
        get("analysis-page").textContent = (analysisPage + 1) + " / " + total;
        get("analysis-prev").disabled = analysisPage === 0;
        get("analysis-next").disabled = analysisPage >= total - 1;
    }
    get("analysis-prev").onclick = () => { analysisPage--; showAnalysis(); };
    get("analysis-next").onclick = () => { analysisPage++; showAnalysis(); };
    get("analyze").onclick = perform(async () => {
        const file = persist();
        if (!file) return;
        useProject();
        const result = await author.buildProject(file, tools(), isPremiere, true, message, session.revision);
        analysis = result;
        analysisPage = 0;
        const count = result.unmappedLabels?.length || 0;
        get("analysis-info").textContent = "已分析 " + result.intervals.length + " 个区间" +
            (count ? " · 未映射标签：" + result.unmappedLabels.join("、") : "");
        showAnalysis();
        get("analysis-review").hidden = false;
        message("对白分析完成。");
    });

    async function tracks() {
        sequenceId = "";
        track.replaceChildren();
        const [id, ...pairs] = await callHost("tracks");
        for (let index = 0; index < pairs.length; index += 2) track.add(new Option(pairs[index + 1], pairs[index]));
        sequenceId = pairs.length ? id : "";
    }
    get("refresh").onclick = perform(tracks);
    get("open-bundle").onclick = perform(() => {
        const [file] = picker("选择 lip-sync.json", ["json"]);
        if (!file) return;
        useProject();
        external = reader.loadBundle(file, isPremiere);
        get("bundle-name").textContent = external.name + " · " + external.frameCount + " 帧";
        message("已选择外部交换包，写入时间线时将使用这个包。");
    });
    get("use-project").onclick = perform(() => {
        useProject();
        message("写入时间线时将使用当前口型项目。");
    });
    async function output(action) {
        let dialogue, replacement, previous;
        if (action === "insert" || action === "place") {
            dialogue = await selectedDialogue();
            if (action === "insert" && (dialogue[2] !== sequenceId || !track.value)) {
                await tracks();
                message("已刷新轨道。请选择目标视频轨后再次插入。");
                return;
            }
        } else if (action === "replace") {
            replacement = await callHost("replacement");
            previous = reader.loadBundle(path.resolve(path.dirname(replacement[1]), "..", "lip-sync.json"), true);
        }
        const file = external ? null : persist();
        if (!file && !external) return;
        const packet = external || await author.buildProject(file, tools(), isPremiere, false, message, session.revision);
        if (dialogue) reader.verifyWav(dialogue[1], packet.audio, packet.audio.sourceStartFrame);
        if (action === "insert") {
            await callHost("insert", packet, dialogue[0], track.value);
            message("已将嘴层对齐并插入所选轨道。");
        } else if (action === "replace") {
            if (!reader.matchingReplacement(previous, packet)) throw new Error("更新需要相同的对白区间、画布、帧率和帧数。");
            await callHost("replace", packet, replacement[0], replacement[1]);
            message("已更新嘴层。");
        } else {
            const [name, keys] = await callHost("makeComp", packet, dialogue ? dialogue[0] : "");
            message((action === "place" ? "已对齐到当前合成 · " : "") + name + " · " + keys + " 个保持关键帧");
        }
    }
    for (const action of ["insert", "replace", "place", "compose"]) {
        get(action).onclick = perform(() => output(action));
    }
    get(isPremiere ? "premiere" : "after-effects").hidden = false;
    render();
    if (isPremiere) get("refresh").click();
}());
