"""Bounded VAD segmentation without importing a model or saving microphone data."""
from collections import deque
from dataclasses import dataclass
import uuid


@dataclass
class AudioJob:
    item_id: str
    pcm: bytes
    final: bool
    start_sample: int
    end_sample: int
    overlap_samples: int = 0
    forced_cut: bool = False


def trim_overlap(previous, current, samples):
    # The same audio is replayed only across a forced cut. Keep punctuation
    # outside the repeated prefix and avoid matching a single character.
    if not samples or not previous:
        return current
    suffix = ''.join(c for c in previous[-80:] if c.isalnum())
    offsets = [i for i, c in enumerate(current[:80]) if c.isalnum()]
    limit = min(len(offsets), len(suffix), 40)
    for size in range(limit, 1, -1):
        if suffix.endswith(''.join(current[i] for i in offsets[:size])):
            return current[offsets[size-1]+1:].lstrip(' ，。！？、,.!?')
    return current


class Segmenter:
    def __init__(self, rate=16000, partial_ms=640, silence_ms=560, max_seconds=15):
        self.rate = rate
        self.partial_samples = rate * partial_ms // 1000
        self.silence_samples = rate * silence_ms // 1000
        self.max_samples = rate * max_seconds
        self.preroll = deque(maxlen=8)
        self.offset = 0
        self.audio = bytearray()
        self.item_id = None
        self.quiet = 0
        self.last_partial = 0
        self.overlap_samples = 0

    def push(self, pcm, probability):
        if not pcm or len(pcm) % 2:
            raise ValueError('PCM16 frames must contain complete samples')
        count = len(pcm) // 2
        self.offset += count
        events, jobs = [], []
        if self.item_id is None:
            if probability < .5:
                if len(self.preroll) == self.preroll.maxlen:
                    self.overlap_samples = 0
                self.preroll.append(pcm)
                return events, jobs
            self.item_id = 'item_' + uuid.uuid4().hex
            self.audio = bytearray(b''.join(self.preroll))
            self.start_sample = self.offset - count - len(self.audio) // 2
            self.preroll.clear()
            self.quiet = 0
            self.last_partial = 0
            events.append({'type': 'input_audio_buffer.speech_started', 'item_id': self.item_id, 'audio_start_ms': self.start_sample * 1000 // self.rate})
        self.audio.extend(pcm)
        self.quiet = self.quiet + count if probability < .35 else 0
        size = len(self.audio) // 2
        final = self.quiet >= self.silence_samples or size >= self.max_samples
        forced = size >= self.max_samples and self.quiet < self.silence_samples
        if final or size - self.last_partial >= self.partial_samples:
            jobs.append(AudioJob(self.item_id, bytes(self.audio), final, self.start_sample, self.offset, self.overlap_samples, forced))
            self.last_partial = size
        if final:
            events.append({'type': 'input_audio_buffer.speech_stopped', 'item_id': self.item_id, 'audio_end_ms': self.offset * 1000 // self.rate})
            overlap = bytes(self.audio[-self.rate * 2 * 800 // 1000:]) if forced else b''
            self.audio.clear()
            self.item_id = None
            self.quiet = 0
            self.overlap_samples = len(overlap) // 2
            if overlap:
                self.preroll.append(overlap)
        return events, jobs

    def flush(self):
        if self.item_id is None:
            return None
        job = AudioJob(self.item_id, bytes(self.audio), True, self.start_sample, self.offset, self.overlap_samples)
        self.audio.clear()
        self.item_id = None
        self.overlap_samples = 0
        self.preroll.clear()
        return job
