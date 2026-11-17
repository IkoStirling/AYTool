/* ExtendScript host methods shared by the CEP panel and native smoke tests. */
var AliyatLipSync = (function () {
    var ticksPerSecond = 254016000000;
    var binName = "Aliyat Lip Sync";
    var itemPrefix = "AY Mouth - ";

    function requireValue(value, message) {
        if (!value) throw new Error(message);
    }

    function result(action) {
        try {
            var values = action();
            var fields = ["ok"];
            for (var i = 0; i < values.length; i++) fields.push(encodeURIComponent(String(values[i])));
            return fields.join("|");
        } catch (error) {
            return "error|" + encodeURIComponent(error.message || String(error));
        }
    }

    function ticks(value) {
        var number = Number(value);
        requireValue(isFinite(number) && number >= 0 && number <= 9007199254740991 &&
            Math.floor(number) === number, "Invalid host time.");
        return number;
    }

    function frameTicks(bundle) {
        return ticks(Math.round(ticksPerSecond * bundle.fps.denominator / bundle.fps.numerator));
    }

    function positionFor(audio, bundle, sequenceTimebase) {
        var frame = frameTicks(bundle);
        requireValue(frame === ticks(sequenceTimebase), "The sequence and PNG bundle must use the same frame rate.");
        var samples = bundle.audio;
        var sourceStart = Math.round(samples.sourceStartFrame / samples.sampleRate * ticksPerSecond);
        var sourceEnd = Math.round((samples.sourceStartFrame + samples.sourceFrameCount) /
            samples.sampleRate * ticksPerSecond);
        var tolerance = Math.ceil(ticksPerSecond / samples.sampleRate);
        requireValue(sourceStart >= audio.inPoint - tolerance && sourceEnd <= audio.outPoint + tolerance,
            "The selected dialogue must contain the source range exported in this bundle.");
        var exactStart = audio.start + Math.max(0, sourceStart - audio.inPoint);
        var start = ticks(Math.round(exactStart / frame) * frame);
        return { start: start, end: ticks(start + bundle.frameCount * frame), frame: frame };
    }

    function premiereSequence() {
        requireValue(app.isDocumentOpen(), "Open a Premiere project first.");
        var sequence = app.project && app.project.activeSequence;
        requireValue(sequence, "Open a Premiere sequence first.");
        return sequence;
    }

    function audiblyNormal(clip) {
        return clip.getSpeed() === 1 && !clip.isSpeedReversed();
    }

    function selection(sequence, mediaType) {
        var selected = sequence.getSelection();
        var matches = [];
        for (var i = 0; i < selected.length; i++) {
            if (String(selected[i].mediaType).toLowerCase() === mediaType) matches.push(selected[i]);
        }
        requireValue(matches.length === 1 && matches[0].projectItem,
            mediaType === "audio" ? "Select one dialogue audio clip." : "Select one imported mouth overlay.");
        return matches[0];
    }

    function sequenceToken(sequence) {
        return [app.project.documentID, sequence.sequenceID].join("/");
    }

    function clipToken(sequence, clip) {
        return [sequenceToken(sequence), clip.nodeId, clip.projectItem.nodeId,
            clip.start.ticks, clip.end.ticks, clip.inPoint.ticks, clip.outPoint.ticks].join("/");
    }

    function pathKey(value) {
        var name = new File(value).fsName;
        return Folder.fs === "Windows" ? name.toLowerCase() : name;
    }

    function dialogueSource(clip) {
        requireValue(audiblyNormal(clip), "Use forward dialogue at normal playback speed.");
        var wav = clip.projectItem.getMediaPath();
        requireValue(wav && /\.wav$/i.test(wav), "Select the original PCM WAV dialogue clip.");
        return wav;
    }

    function dialogueToken(sequence, clip, wav) {
        return clipToken(sequence, clip) + "/" + pathKey(wav);
    }

    function assertMediaPath(item, file) {
        var actual = item.getMediaPath();
        requireValue(actual && pathKey(actual) === pathKey(file),
            "Premiere did not retain the expected media path.");
    }

    function assertNoOverlap(track, placement) {
        var clips = track.clips;
        for (var i = 0; i < clips.numItems; i++) {
            if (ticks(clips[i].start.ticks) < placement.end && ticks(clips[i].end.ticks) > placement.start) {
                throw new Error("Choose a video track with an empty range for this overlay.");
            }
        }
    }

    function videoTrack(sequence, trackId) {
        for (var i = 0; i < sequence.videoTracks.numTracks; i++) {
            var track = sequence.videoTracks[i];
            if (String(track.id) === trackId) {
                requireValue(!(track.isLocked && track.isLocked()), "Choose an unlocked video track.");
                return track;
            }
        }
        throw new Error("The selected video track is unavailable. Refresh the tracks.");
    }

    function binForMedia() {
        var root = app.project.rootItem;
        var children = root.children;
        for (var i = 0; i < children.numItems; i++) {
            if (children[i].name === binName && children[i].type === ProjectItemType.BIN) return children[i];
        }
        return root.createBin(binName);
    }

    function importSequence(bundle, bin) {
        requireValue(app.project.importFiles([bundle.firstFrame], true, bin, true),
            "Premiere could not import the numbered PNG sequence.");
        var item = null;
        for (var j = 0; j < bin.children.numItems; j++) {
            var candidate = bin.children[j];
            var media = candidate.getMediaPath();
            if (media && pathKey(media) === pathKey(bundle.firstFrame)) item = candidate;
        }
        requireValue(item, "Premiere did not return a distinct PNG sequence item.");
        item.name = itemPrefix + bundle.name;
        return item;
    }

    function assertFrameRate(item, expectedTicks) {
        var interpretation = item.getFootageInterpretation();
        requireValue(interpretation && interpretation.frameRate > 0 &&
            Math.abs(ticksPerSecond / interpretation.frameRate - expectedTicks) < 200000,
            "Premiere could not interpret the PNG sequence at the requested frame rate.");
    }

    function assertMediaExtent(item, expected) {
        var sourceIn = item.getInPoint(1);
        var sourceOut = item.getOutPoint(1);
        requireValue(sourceIn && sourceOut && ticks(sourceIn.ticks) === 0 &&
            Math.abs(ticks(sourceOut.ticks) - expected) <= 10000,
            "Premiere did not recognize the PNG sequence's full duration.");
    }

    function generatedOverlay(sequence) {
        var clip = selection(sequence, "video");
        var item = clip.projectItem;
        requireValue(item.name.indexOf(itemPrefix) === 0 &&
            String(item.treePath).replace(/\\/g, "/").indexOf("/" + binName + "/") >= 0,
            "Select a mouth overlay imported by this panel.");
        return clip;
    }

    function countMediaUses(item) {
        var count = 0;
        var sequences = app.project.sequences;
        for (var i = 0; i < sequences.numSequences; i++) {
            var groups = [sequences[i].videoTracks, sequences[i].audioTracks];
            for (var group = 0; group < groups.length; group++) {
                for (var track = 0; track < groups[group].numTracks; track++) {
                    var clips = groups[group][track].clips;
                    for (var k = 0; k < clips.numItems; k++) {
                        var media = clips[k].projectItem;
                        if (media && media.nodeId === item.nodeId) count++;
                    }
                }
            }
        }
        return count;
    }

    var premiere = {
        tracks: function () {
            var sequence = premiereSequence();
            var values = [sequenceToken(sequence)];
            for (var i = 0; i < sequence.videoTracks.numTracks; i++) {
                var track = sequence.videoTracks[i];
                values.push(track.id, track.name || "V" + (i + 1));
            }
            return values;
        },
        dialogue: function () {
            var sequence = premiereSequence();
            var clip = selection(sequence, "audio");
            var wav = dialogueSource(clip);
            return [dialogueToken(sequence, clip, wav), wav, sequenceToken(sequence),
                ticks(clip.inPoint.ticks) / ticksPerSecond, ticks(clip.outPoint.ticks) / ticksPerSecond,
                sequence.timebase, sequence.frameSizeHorizontal, sequence.frameSizeVertical];
        },
        insert: function (bundle, token, trackId) {
            var sequence = premiereSequence();
            var clip = selection(sequence, "audio");
            requireValue(dialogueToken(sequence, clip, dialogueSource(clip)) === token,
                "The selected dialogue changed. Select it again.");
            var placement = positionFor({start: ticks(clip.start.ticks), inPoint: ticks(clip.inPoint.ticks),
                outPoint: ticks(clip.outPoint.ticks)}, bundle, sequence.timebase);
            assertNoOverlap(videoTrack(sequence, trackId), placement);
            var bin = binForMedia();
            requireValue(bin, "Could not create the mouth-overlay media bin.");
            var imported = bin.createBin(bundle.name);
            requireValue(imported, "Could not create a bin for this PNG sequence.");
            try {
                var item = importSequence(bundle, imported);
                item.setOverrideFrameRate(bundle.fps.numerator / bundle.fps.denominator);
                assertFrameRate(item, placement.frame);
                assertMediaExtent(item, placement.end - placement.start);
                var track = videoTrack(sequence, trackId);
                assertNoOverlap(track, placement);
                track.overwriteClip(item, placement.start / ticksPerSecond);
                var clips = track.clips;
                for (var i = 0; i < clips.numItems; i++) {
                    var overlay = clips[i];
                    if (overlay.projectItem && overlay.projectItem.nodeId === item.nodeId) {
                        requireValue(ticks(overlay.start.ticks) === placement.start,
                            "Premiere placed the overlay at an unexpected start time.");
                        if (ticks(overlay.end.ticks) === placement.end - placement.frame) {
                            // Premiere 22 can shorten an interpreted image sequence by one frame on overwrite.
                            var end = new Time();
                            end.ticks = String(placement.end);
                            overlay.end = end;
                        }
                        requireValue(ticks(overlay.end.ticks) === placement.end,
                            "Premiere did not place the full overlay duration.");
                        return [item.name];
                    }
                }
                throw new Error("Premiere did not place the overlay. Check whether the target track is locked.");
            } catch (error) {
                // The bin and its media belong to this import, including any resulting timeline clip.
                try {
                    imported.deleteBin();
                } catch (cleanupError) {
                    throw new Error(error.message + " Premiere could not remove the new media bin: " +
                        cleanupError.message);
                }
                throw error;
            }
        },
        replacement: function () {
            var sequence = premiereSequence();
            var clip = generatedOverlay(sequence);
            return [clipToken(sequence, clip), clip.projectItem.getMediaPath()];
        },
        replace: function (bundle, token, previousPath) {
            var sequence = premiereSequence();
            var clip = generatedOverlay(sequence);
            var item = clip.projectItem;
            assertMediaPath(item, previousPath);
            requireValue(clipToken(sequence, clip) === token, "The selected mouth overlay changed.");
            requireValue(countMediaUses(item) === 1, "This media is used by more than one timeline clip.");
            requireValue(item.canChangeMediaPath(), "Premiere cannot relink this PNG sequence.");
            requireValue(pathKey(previousPath) !== pathKey(bundle.firstFrame), "Choose a new, separate bundle.");
            var expectedTicks = frameTicks(bundle);
            var rate = bundle.fps.numerator / bundle.fps.denominator;
            assertFrameRate(item, expectedTicks);
            assertMediaExtent(item, bundle.frameCount * expectedTicks);
            try {
                item.changeMediaPath(bundle.firstFrame, true);
                assertMediaPath(item, bundle.firstFrame);
                item.setOverrideFrameRate(rate);
                assertFrameRate(item, expectedTicks);
                assertMediaExtent(item, bundle.frameCount * expectedTicks);
                requireValue(clipToken(sequence, clip) === token, "Premiere changed the clip timing while relinking.");
            } catch (error) {
                try {
                    if (!item.getMediaPath() || pathKey(item.getMediaPath()) !== pathKey(previousPath)) {
                        item.changeMediaPath(previousPath, true);
                    }
                    assertMediaPath(item, previousPath);
                    item.setOverrideFrameRate(rate);
                    assertFrameRate(item, expectedTicks);
                    assertMediaExtent(item, bundle.frameCount * expectedTicks);
                    requireValue(clipToken(sequence, clip) === token, "Premiere changed the clip timing.");
                } catch (rollbackError) {
                    throw new Error("Premiere could not verify restoration of the old overlay. " +
                        "Check the selected clip or undo the relink. " + error.message + " " + rollbackError.message);
                }
                throw error;
            }
            return [item.name];
        }
    };

    function aeDialogue() {
        var comp = app.project && app.project.activeItem;
        requireValue(comp && comp instanceof CompItem, "Open an After Effects composition first.");
        var selected = comp.selectedLayers;
        var layer;
        for (var i = 0; i < selected.length; i++) {
            var item = selected[i];
            if (item.source && item.source.file && /\.wav$/i.test(item.source.file.fsName)) {
                requireValue(!layer, "Select one dialogue WAV layer.");
                layer = item;
            }
        }
        requireValue(layer && layer.stretch === 100 && !layer.timeRemapEnabled,
            "Select one WAV layer at its original playback speed.");
        var wav = layer.source.file.fsName;
        var token = [comp.id, layer.index, layer.startTime, layer.inPoint, layer.outPoint, pathKey(wav)].join("/");
        return { comp: comp, token: token, wav: wav, start: layer.startTime,
            sourceIn: Math.max(0, layer.inPoint - layer.startTime),
            sourceOut: layer.outPoint - layer.startTime };
    }

    function alignAe(bundle, token) {
        var target = aeDialogue();
        requireValue(target.token === token, "The selected dialogue changed. Select it again.");
        var frame = target.comp.frameDuration;
        requireValue(Math.abs(frame * ticksPerSecond - frameTicks(bundle)) < 10000,
            "The composition and mouth layer must use the same frame rate.");
        var audio = bundle.audio;
        var sourceStart = audio.sourceStartFrame / audio.sampleRate;
        var sourceEnd = (audio.sourceStartFrame + audio.sourceFrameCount) / audio.sampleRate;
        requireValue(sourceStart >= target.sourceIn - 1 / audio.sampleRate &&
            sourceEnd <= target.sourceOut + 1 / audio.sampleRate,
        "The selected dialogue must contain the source range in this project.");
        target.position = Math.max(0, Math.round((target.start + sourceStart) / frame) * frame);
        requireValue(target.position + bundle.frameCount * frame <= target.comp.duration + 0.000001,
            "Extend the active composition to fit the complete mouth layer.");
        return target;
    }

    function makeComp(bundle, token) {
        requireValue(app.project, "Open an After Effects project first.");
        var fps = bundle.fps.numerator / bundle.fps.denominator;
        var duration = bundle.frameCount / fps;
        requireValue(fps <= 99 && duration <= 10800, "Frame rate or duration exceeds After Effects limits.");
        var target = token ? alignAe(bundle, token) : null;
        var created = [];
        var placed;
        function own(item) {
            created.push(item);
            return item;
        }
        function footage(file, folder) {
            var item = own(app.project.importFile(new ImportOptions(new File(file))));
            item.parentFolder = folder;
            return item;
        }
        app.beginUndoGroup("Aliyat Lip Sync");
        try {
            var folder = own(app.project.items.addFolder(binName + " - " + bundle.name));
            var library = own(app.project.items.addComp("Mouth poses", bundle.canvas[0], bundle.canvas[1],
                1, bundle.mouths.length / fps, fps));
            library.parentFolder = folder;
            var frameDuration = library.frameDuration;
            for (var i = 0; i < bundle.mouths.length; i++) {
                var mouth = bundle.mouths[i];
                var pose = library.layers.add(footage(mouth.file, folder));
                pose.name = mouth.id;
                var transform = pose.property("ADBE Transform Group");
                transform.property("ADBE Anchor Point").setValue(mouth.pivot);
                transform.property("ADBE Position").setValue(bundle.anchor);
                pose.startTime = i * frameDuration;
                pose.inPoint = pose.startTime;
                pose.outPoint = (i + 1) * frameDuration;
            }
            var comp = own(app.project.items.addComp("Mouth overlay - " + bundle.name, bundle.canvas[0],
                bundle.canvas[1], 1, duration, fps));
            comp.parentFolder = folder;
            var audio = comp.layers.add(footage(bundle.wav, folder));
            audio.name = "Dialogue";
            var layer = comp.layers.add(library);
            layer.name = "Mouth poses";
            layer.startTime = 0;
            layer.inPoint = 0;
            layer.timeRemapEnabled = true;
            var remap = layer.property("ADBE Time Remapping");
            // Removing the last key disables time remapping in After Effects.
            remap.setValueAtTime(0, bundle.cues[0][1] * frameDuration);
            for (var k = remap.numKeys; k > 1; k--) remap.removeKey(k);
            for (var cue = 1; cue < bundle.cues.length; cue++) {
                var row = bundle.cues[cue];
                remap.setValueAtTime(row[0] * comp.frameDuration, row[1] * frameDuration);
            }
            for (var key = 1; key <= remap.numKeys; key++) {
                remap.setInterpolationTypeAtKey(key, KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD);
            }
            layer.outPoint = comp.duration;
            if (target) {
                placed = target.comp.layers.add(comp);
                placed.startTime = target.position;
                placed.inPoint = target.position;
                placed.outPoint = target.position + comp.duration;
                placed.audioEnabled = false;
                target.comp.openInViewer();
            } else {
                comp.openInViewer();
            }
            return [comp.name, remap.numKeys];
        } catch (error) {
            if (placed) {
                try { placed.remove(); } catch (ignoredLayer) { /* Continue removing owned project items. */ }
            }
            for (var owned = created.length - 1; owned >= 0; owned--) {
                try { created[owned].remove(); } catch (ignored) { /* Continue removing owned items. */ }
            }
            throw error;
        } finally {
            app.endUndoGroup();
        }
    }

    return {
        dispatch: function (command, args) {
            return result(function () {
                if (command === "makeComp") return makeComp(args[0], args[1]);
                if (command === "aeDialogue") {
                    var target = aeDialogue();
                    return [target.token, target.wav, target.comp.id, target.sourceIn, target.sourceOut,
                        Math.round(target.comp.frameDuration * ticksPerSecond), target.comp.width, target.comp.height];
                }
                requireValue(Object.prototype.hasOwnProperty.call(premiere, command), "Unknown panel command.");
                return premiere[command].apply(null, args);
            });
        },
        positionFor: positionFor
    };
}());
