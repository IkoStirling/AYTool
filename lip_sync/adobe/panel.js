"use strict";

(function () {
    const get = id => document.getElementById(id);
    const status = get("status");
    const track = get("track");
    const actions = ["insert", "replace", "compose"].map(get);
    let busy = false;
    let packet = null;
    let sequenceId = "";

    function message(text, error = false) {
        status.textContent = text;
        status.classList.toggle("error", error);
    }

    const host = window.__adobe_cep__;
    if (!host || !window.cep_node || !window.cep || !window.cep.fs) {
        get("open").disabled = true;
        message("请在 Adobe CEP 宿主中打开此面板。", true);
        return;
    }
    const isPremiere = JSON.parse(host.getHostEnvironment()).appName === "PPRO";
    const path = window.cep_node.require("path");
    const url = window.cep_node.require("url");
    const folder = path.dirname(url.fileURLToPath(window.location.href));
    const reader = window.cep_node.require(path.join(folder, "bundle.js"));
    get(isPremiere ? "premiere" : "afterEffects").hidden = false;

    function updateButtons() {
        get("open").disabled = busy;
        get("refresh").disabled = busy;
        track.disabled = busy || !sequenceId;
        for (const action of actions) {
            action.disabled = busy || !packet || (action.id === "insert" && !sequenceId);
        }
    }

    function callHost(command, ...args) {
        const literal = JSON.stringify(args).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
        return new Promise((resolve, reject) => {
            host.evalScript("AliyatLipSync.dispatch(" + JSON.stringify(command) + "," + literal + ")", response => {
                try {
                    const parts = response.split("|");
                    const fields = parts.slice(1).map(decodeURIComponent);
                    if (parts[0] !== "ok") throw new Error(fields[0] || response || "Adobe 宿主未响应。");
                    resolve(fields);
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    async function perform(work) {
        if (busy) return;
        busy = true;
        updateButtons();
        try {
            await work();
        } catch (error) {
            message(error.message || String(error), true);
        } finally {
            busy = false;
            updateButtons();
        }
    }

    get("open").onclick = () => perform(async () => {
        const chosen = window.cep.fs.showOpenDialog(false, false, "选择 lip-sync.json", "", ["json"]);
        if (!chosen.data || !chosen.data.length) return;
        packet = null;
        get("bundle").textContent = "等待有效的 lip-sync.json";
        packet = reader.loadBundle(chosen.data[0], isPremiere);
        get("bundle").textContent = packet.name + " · " + packet.frameCount + " 帧 · " +
            (packet.fps.numerator / packet.fps.denominator).toFixed(3) + " fps";
        message("交换包已读取。");
    });

    get("refresh").onclick = () => perform(async () => {
        sequenceId = "";
        track.textContent = "";
        const [id, ...tracks] = await callHost("tracks");
        for (let i = 0; i < tracks.length; i += 2) track.add(new Option(tracks[i + 1], tracks[i]));
        sequenceId = tracks.length ? id : "";
        message(sequenceId ? "选择准备放置嘴层的视频轨。" : "当前序列没有视频轨。");
    });

    get("insert").onclick = () => perform(async () => {
        const [token, source, currentSequence] = await callHost("dialogue");
        if (currentSequence !== sequenceId) throw new Error("活动序列已切换，请刷新轨道。");
        reader.verifyWav(source, packet.audio, packet.audio.sourceStartFrame);
        await callHost("insert", packet, token, track.value);
        message("嘴层已对齐并插入。");
    });

    get("replace").onclick = () => perform(async () => {
        const [token, media] = await callHost("replacement");
        const old = reader.loadBundle(path.resolve(path.dirname(media), "..", "lip-sync.json"), true);
        if (!reader.matchingReplacement(old, packet)) {
            throw new Error("更新需要同一对白区间、画布和帧率的替换包。");
        }
        await callHost("replace", packet, token, media);
        message("嘴层素材已更新。");
    });

    get("compose").onclick = () => perform(async () => {
        const [name, count] = await callHost("makeComp", packet);
        message(name + " 已创建，共 " + count + " 个保持关键帧。");
    });

    if (isPremiere) get("refresh").click();
}());
