"""Local transcribe.cpp with session-local Silero VAD. No LLM, TTS or tool pipeline."""
import asyncio
import base64
import itertools
import json
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from streaming import Segmenter, trim_overlap

jobs = asyncio.PriorityQueue(maxsize=16)
sequence = itertools.count()
clients = set()
model = vad_template = None


def load_models():
    from transcribe_cpu import LocalRecognizer, load_vad
    global model, vad_template
    vad_template = load_vad(os.environ['TALK_VAD_PATH'])
    model = LocalRecognizer(os.environ['TALK_TRANSCRIBE_DIR'], os.environ['TALK_ASR_MODEL'],
                            int(os.getenv('TALK_ASR_THREADS', '6')), cpu=os.getenv('TALK_ASR_DEVICE', 'cpu') == 'cpu')


async def worker():
    while True:
        _, _, session, job, language = await jobs.get()
        try:
            if session.closed or not job.final and job.item_id in session.completed:
                continue
            text = await asyncio.to_thread(model.transcribe, job.pcm, language)
            if session.closed:
                continue
            if job.forced_cut:
                text = text.rstrip('。')
            text = trim_overlap(session.previous_text, text, job.overlap_samples)
            if job.final:
                session.completed.add(job.item_id)
                session.previous_text = text
            elif job.item_id in session.completed:
                continue
            event = {'type': 'conversation.item.input_audio_transcription.' + ('completed' if job.final else 'delta'),
                     'item_id': job.item_id, 'start_sample': job.start_sample, 'end_sample': job.end_sample,
                     'overlap_samples': job.overlap_samples}
            event['transcript' if job.final else 'delta'] = text
            await session.send(event)
        except Exception as error:
            await session.send({'type': 'error', 'error': {'message': 'ASR inference failed: ' + type(error).__name__}})
        finally:
            if not job.final:
                session.partial_pending = False
            jobs.task_done()


@asynccontextmanager
async def lifespan(_app):
    await asyncio.to_thread(load_models)
    task = asyncio.create_task(worker())
    try:
        yield
    finally:
        # Drain any native inference before freeing the transcribe.cpp session.
        await jobs.join()
        task.cancel()
        model.close()


app = FastAPI(lifespan=lifespan)


@app.get('/health')
async def health():
    return {'ready': model is not None, 'pid': os.getpid(), 'role': 'asr', 'model': model.name, 'vad': 'Silero',
            'partial_mode': 'snapshot', 'queue': jobs.qsize(), 'clients': len(clients), 'bounded_segments': True, 'backend': model.backend, 'device': model.device}


class Session:
    def __init__(self, ws):
        self.ws, self.closed = ws, False
        from transcribe_cpu import SileroStream
        self.vad = SileroStream(vad_template)
        self.language = 'zh'
        self.segmenter = Segmenter()
        self.completed, self.previous_text = set(), ''
        self.partial_pending = False
        self.buffer = bytearray()
        self.lock = asyncio.Lock()

    async def send(self, event):
        if self.closed:
            return
        try:
            async with self.lock:
                await self.ws.send_json(event)
        except Exception:
            self.closed = True

    async def queue(self, job):
        if not job.final and self.partial_pending:
            return
        if jobs.full():
            raise ValueError('ASR queue is full; input must pause instead of losing final text')
        if not job.final:
            self.partial_pending = True
        jobs.put_nowait((0 if job.final else 2, next(sequence), self, job, self.language))


@app.websocket('/v1/asr')
async def asr(ws: WebSocket):
    if ws.headers.get('origin'):
        # Talk uses a Node client. Do not expose local inference to arbitrary websites.
        await ws.close(code=1008)
        return
    await ws.accept()
    if len(clients) >= 2:
        await ws.send_json({'type': 'error', 'error': {'message': 'ASR capacity busy'}})
        await ws.close()
        return
    session = Session(ws)
    clients.add(session)
    await session.send({'type': 'session.created', 'session': {'type': 'transcription', 'partial_mode': 'snapshot'}})
    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > 32000:
                raise ValueError('ASR frame too large')
            event = json.loads(raw)
            if event.get('type') == 'session.update':
                session.language = 'en' if event.get('session', {}).get('language') == 'en' else 'zh'
                milliseconds = event.get('session', {}).get('max_segment_ms', 5000)
                milliseconds = max(2000, min(15000, int(milliseconds)))
                session.segmenter.max_samples = session.segmenter.rate * milliseconds // 1000
                await session.send({'type': 'session.updated', 'session': {'type': 'transcription', 'partial_mode': 'snapshot', 'max_segment_ms': milliseconds, 'tools': []}})
            elif event.get('type') == 'input_audio_buffer.append':
                pcm = base64.b64decode(event.get('audio', ''), validate=True)
                if len(pcm) % 2 or len(pcm) > 16000:
                    raise ValueError('Expected bounded mono PCM16 16kHz audio')
                session.buffer.extend(pcm)
                while len(session.buffer) >= 1024:
                    frame = bytes(session.buffer[:1024])
                    del session.buffer[:1024]
                    probability = session.vad.probability(frame)
                    events, pending = session.segmenter.push(frame, probability)
                    for signal in events:
                        await session.send(signal)
                    for job in pending:
                        await session.queue(job)
            elif event.get('type') == 'input_audio_buffer.commit':
                if session.buffer and session.segmenter.item_id:
                    session.segmenter.audio.extend(session.buffer)
                    session.segmenter.offset += len(session.buffer) // 2
                session.buffer.clear()
                job = session.segmenter.flush()
                if job:
                    await session.send({'type': 'input_audio_buffer.speech_stopped', 'item_id': job.item_id})
                    await session.queue(job)
    except WebSocketDisconnect:
        pass
    except Exception as error:
        await session.send({'type': 'error', 'error': {'message': str(error) if isinstance(error, ValueError) else type(error).__name__}})
    finally:
        session.closed = True
        clients.discard(session)


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='127.0.0.1', port=int(os.getenv('TALK_ASR_PORT', '8777')), ws_max_size=65536)
