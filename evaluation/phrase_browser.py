"""Replay short, local PCM clips through the preview's unmodified Small worker."""

import argparse
import base64
import hashlib
import json
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen
import wave

from playwright.sync_api import sync_playwright


def clips(manifest):
    for group in manifest:
        path = Path(group["wav"])
        with wave.open(str(path), "rb") as recording:
            if (recording.getnchannels(), recording.getsampwidth(), recording.getframerate()) != (1, 2, 16000):
                raise ValueError(f"{path} must be 16 kHz mono PCM16 WAV")
            for clip in group["clips"]:
                start, end = clip["range"]
                if not 0 <= start < end <= recording.getnframes() / 16000 or end - start > 20:
                    raise ValueError(f"Invalid evaluation clip bounds: {clip}")
                recording.setpos(round(start * 16000))
                samples = recording.readframes(round((end - start) * 16000))
                yield (group["vod"], group["offset"] + start, group["offset"] + end,
                       clip["id"], base64.b64encode(samples).decode("ascii"),
                       hashlib.sha256(samples).hexdigest())


def fixture_manifest(fixture, wav_root, batch):
    groups = []
    for clip in fixture["clips"]:
        if clip.get("batch", "initial") != batch:
            continue
        vod = clip["vod"]
        source = clip.get("recording", fixture["meetings"][str(vod)])
        wav = wav_root / source["localWav"]
        offset = source["wavStart"]
        if not groups or groups[-1]["wav"] != str(wav):
            with wav.open("rb") as audio:
                if hashlib.file_digest(audio, "sha256").hexdigest() != source["wavSha256"]:
                    raise ValueError(f"Source WAV differs from the measured recording: {wav}")
            groups.append({"vod": vod, "wav": str(wav), "offset": offset, "clips": []})
        groups[-1]["clips"].append({"id": clip["id"],
                                    "range": [clip["start"] - offset, clip["end"] - offset]})
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--wav-root", type=Path, help="root of local fixture WAVs")
    parser.add_argument("--batch", choices=["initial", "followup"], default="initial")
    parser.add_argument("--origin", default="http://127.0.0.1:4190")
    parser.add_argument("--profile", type=Path)
    args = parser.parse_args()
    origin = args.origin.rstrip("/")
    if urlsplit(origin).hostname not in {"127.0.0.1", "localhost"}:
        parser.error("Use a loopback preview")
    manifest = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
    if isinstance(manifest, dict):
        if not args.wav_root:
            parser.error("Replay from the scored fixture requires --wav-root")
        manifest = fixture_manifest(manifest, args.wav_root, args.batch)
    prepared = list(clips(manifest))
    if not prepared:
        parser.error("No matching audio clips")
    with urlopen(f"{origin}/asr/worker.js", timeout=15) as response:
        worker_hash = hashlib.sha256(response.read()).hexdigest()
    with sync_playwright() as playwright:
        if args.profile:
            context = playwright.chromium.launch_persistent_context(str(args.profile), channel="chrome", headless=True)
        else:
            browser = playwright.chromium.launch(channel="chrome", headless=True)
            context = browser.new_context()
        page = context.new_page()
        page.route("**/__phrase_eval", lambda route: route.fulfill(
            status=200, content_type="text/html", body="<title>Local phrase evaluation</title>",
            headers={"Cross-Origin-Opener-Policy": "same-origin",
                     "Cross-Origin-Embedder-Policy": "credentialless"},
        ))
        page.goto(f"{origin}/__phrase_eval")
        settings = page.evaluate("""() => ({
            crossOriginIsolated, hardwareConcurrency: navigator.hardwareConcurrency,
            userAgent: navigator.userAgent
        })""")
        hints = "경제환경위원회"
        page.evaluate("""hints => {
            window.worker = new Worker('/asr/worker.js', {type: 'module'});
            window.output = {};
            worker.onerror = error => { window.output = {type: 'error', message: error.message}; };
            worker.onmessage = ({data}) => {
                if (data.type !== 'progress') window.output = data;
            };
            worker.postMessage({type: 'init', quality: 'shared-grade', hints});
        }""", hints)
        page.wait_for_function("['ready','error'].includes(window.output.type)", timeout=180000)
        ready = page.evaluate("output")
        if ready["type"] != "ready":
            raise RuntimeError(ready)
        print(json.dumps({"metadata": {**settings, "workerSha256": worker_hash, "hints": hints,
                                      "model": ready["model"], "quality": "shared-grade"}},
                         ensure_ascii=False), flush=True)
        last_vod = None
        for vod, start, end, clip_id, samples, samples_hash in prepared:
            # Reset prior-hypothesis linkage between meetings, even if their source times touch.
            if last_vod is not None and vod != last_vod:
                page.evaluate("""() => {
                    window.output = {};
                    worker.postMessage({type: 'audio', samples: new Float32Array(0), start: -100, end: -99});
                }""")
                page.wait_for_function("window.output.type === 'result'", timeout=5000)
            last_vod = vod
            started = time.monotonic()
            page.evaluate("""([start, end, encoded]) => {
                const pcm = new Int16Array(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer);
                const samples = Float32Array.from(pcm, v => v / 32768);
                window.output = {};
                worker.postMessage({type: 'audio', start, end, samples}, [samples.buffer]);
            }""", [start, end, samples])
            page.wait_for_function("['result','error'].includes(window.output.type)", timeout=110000)
            result = page.evaluate("window.output")
            if result["type"] != "result":
                raise RuntimeError(result)
            print(json.dumps({"id": clip_id, "vod": vod, "start": start, "end": end,
                              "pcmSha256": samples_hash, "raw": result["text"],
                              "rejected": result["rejected"], "decodeSeconds": round(time.monotonic() - started, 2)},
                             ensure_ascii=False), flush=True)
        context.close()


if __name__ == "__main__":
    main()
