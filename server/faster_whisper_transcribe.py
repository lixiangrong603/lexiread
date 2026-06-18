"""
faster-whisper bridge: transcribe audio, output JSON with word timestamps.
Progress reported on stderr as JSON lines; final result on stdout.
"""
import argparse
import json
import sys
import re
import time
import os
import sys

# Force UTF-8 on Windows (Python defaults to system code page like GBK)
sys.stdout.reconfigure(encoding='utf-8')  # type: ignore[attr-defined]
sys.stderr.reconfigure(encoding='utf-8')  # type: ignore[attr-defined]

# Use HF mirror for China
if not os.environ.get("HF_ENDPOINT"):
    os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("audio", help="Audio file path (.wav)")
    parser.add_argument("--language", default="auto", help="Language code (zh, en, fr, auto)")
    parser.add_argument("--model", default="tiny", help="Model size or path")
    parser.add_argument("--model-dir", default=None, help="Model cache directory")
    parser.add_argument("--prompt", default=None, help="Initial prompt to guide transcription")
    parser.add_argument("--device", default="cpu", help="Device: cpu or cuda")
    parser.add_argument("--compute-type", default="int8", help="Compute type: int8, float16, etc.")
    args = parser.parse_args()

    from faster_whisper import WhisperModel

    lang = None if args.language == "auto" else args.language

    model_kwargs = {
        "device": args.device,
        "compute_type": args.compute_type,
    }
    if args.model_dir:
        model_kwargs["download_root"] = args.model_dir

    print(f"[faster-whisper] Loading model '{args.model}'...", file=sys.stderr)
    model = WhisperModel(args.model, **model_kwargs)
    print(f"[faster-whisper] Model loaded. Starting transcription...", file=sys.stderr)

    # Get audio duration for progress estimation
    try:
        from av import open as av_open
        container = av_open(args.audio)
        audio_stream = container.streams.audio[0]
        if audio_stream.duration is not None and audio_stream.time_base is not None:
            audio_duration_s = float(audio_stream.duration * audio_stream.time_base)
        else:
            audio_duration_s = 0
        container.close()
    except Exception:
        audio_duration_s = 0

    transcribe_kwargs = {
        "language": lang,
        "word_timestamps": False,
        "vad_filter": True,
    }
    if args.prompt:
        transcribe_kwargs["initial_prompt"] = args.prompt

    segments, info = model.transcribe(args.audio, **transcribe_kwargs)

    detected_lang = info.language
    print(f"[faster-whisper] Detected language: {detected_lang}, duration: {info.duration:.1f}s", file=sys.stderr)

    duration_ms = int(info.duration * 1000)
    words = []
    segments_out = []
    full_text_parts = []
    segment_count = 0

    for segment in segments:
        segment_count += 1
        seg_text = segment.text.strip()
        if seg_text:
            full_text_parts.append(seg_text)
            segments_out.append({
                "text": seg_text,
                "startMs": round(segment.start * 1000),
                "endMs": round(segment.end * 1000),
            })

        # Use word-level timestamps from faster-whisper when available
        if segment.words:
            for w in segment.words:
                text = w.word.strip()
                if not text:
                    continue
                words.append({
                    "text": text,
                    "startMs": round(w.start * 1000),
                    "endMs": round(w.end * 1000),
                })
        else:
            # Fallback: approximate word positions from segment timestamps
            tokens = re.findall(r"[\w'一-鿿㐀-䶿]+", seg_text)
            if tokens:
                seg_dur = segment.end - segment.start
                total_chars = sum(len(t) for t in tokens) or len(tokens)
                cursor = segment.start
                for token in tokens:
                    token_dur = max(0.001, (seg_dur * len(token)) / total_chars)
                    words.append({
                        "text": token,
                        "startMs": round(cursor * 1000),
                        "endMs": round((cursor + token_dur) * 1000),
                    })
                    cursor += token_dur

        # Progress report
        if audio_duration_s > 0 and segment.end > 0:
            progress = min(segment.end / audio_duration_s, 0.99)
        else:
            progress = 0
        progress_msg = json.dumps({
            "type": "progress",
            "wordCount": len(words),
            "estimatedProgress": progress,
        }, ensure_ascii=False)
        print(progress_msg, file=sys.stderr, flush=True)

    full_text = " ".join(full_text_parts).strip()

    result = {
        "fullText": full_text,
        "durationMs": duration_ms,
        "words": words,
        "segments": segments_out,
        "segmentCount": segment_count,
        "detectedLanguage": detected_lang,
    }
    print(json.dumps(result, ensure_ascii=False))
    print(f"[faster-whisper] Done: {segment_count} segments, {len(words)} words", file=sys.stderr)


if __name__ == "__main__":
    main()
