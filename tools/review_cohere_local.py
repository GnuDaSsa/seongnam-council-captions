"""Compare a local Cohere Transcribe 2 checkpoint on fixed Korean PCM windows."""
import argparse
import json
import time
from pathlib import Path

RATE = 16000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, help="local Transformers checkpoint")
    parser.add_argument("pcm", type=Path, help="16 kHz mono float32 little-endian")
    parser.add_argument("--words", action="store_true", help="requires matching torchaudio")
    args = parser.parse_args()
    if not args.model.is_dir() or not args.pcm.is_file():
        parser.error("expected a local model directory and PCM file")

    import numpy as np
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

    if not 0 < args.pcm.stat().st_size <= RATE * 4 * 30 or args.pcm.stat().st_size % 4:
        parser.error("provide up to 30 seconds of complete float32 samples")
    pcm = np.fromfile(args.pcm, dtype="<f4")
    if not np.isfinite(pcm).all():
        parser.error("invalid samples")
    torch.set_num_threads(3)
    torch.manual_seed(0)
    processor = AutoProcessor.from_pretrained(args.model, local_files_only=True)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(
        args.model, local_files_only=True, dtype=torch.float32
    ).eval()
    result = {"windows": []}
    if args.words:
        result["words"] = []
    with torch.inference_mode():
        for offset in range(0, len(pcm), RATE * 10):
            clip = pcm[offset:offset + RATE * 10]
            start = offset / RATE
            before = time.perf_counter()
            inputs = processor.apply_transcription_request(
                clip, language="ko", transcript_mode="verbatim"
            )
            outputs = model.generate(**inputs, return_alignment_logits=args.words)
            ids = outputs.sequences if args.words else outputs
            text = processor.decode(ids, skip_special_tokens=True,
                                    audio_chunk_index=inputs["audio_chunk_index"])[0]
            if args.words:
                aligned = processor.align_word_timestamps(
                    [text], outputs.alignment_logits, inputs["attention_mask"],
                    language="ko", audio_chunk_index=inputs["audio_chunk_index"]
                )[0]
                if aligned.get("unaligned_words"):
                    raise ValueError("Incomplete word alignment")
                for chunk in aligned["chunks"]:
                    left, right = chunk["timestamp"]
                    result["words"].append(dict(word=chunk["text"], start=start + left,
                                                end=start + right))
            result["windows"].append(dict(start=start, duration=len(clip) / RATE,
                                          seconds=round(time.perf_counter() - before, 3), text=text))
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
