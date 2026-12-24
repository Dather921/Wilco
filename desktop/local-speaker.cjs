const {spawn} = require('node:child_process');
const path = require('node:path');

const bytesPerMs = 32;
const unavailable = '声纹过滤已停止，请在设置里的“只听我说”重新登记或关闭。';

// The reference stays in the child. No microphone data goes through argv or a file.
class NativeSpeaker {
  constructor(driverDir) {
    this.child = spawn(path.join(driverDir, 'wake', 'SpeakerOnnx.exe'), [], {
      cwd: path.join(driverDir, 'speaker'), windowsHide: true, stdio: ['pipe','pipe','ignore']
    });
    this.pending = [];
    this.data = Buffer.alloc(0);
    this.child.on('error', () => this.close());
    this.child.once('exit', () => this.close());
    this.child.stdin.on('error', () => this.close());
    this.child.stdout.on('error', () => this.close());
    this.child.stdout.on('data', chunk => {
      this.data = Buffer.concat([this.data, chunk]);
      while (this.data.length >= 4) {
        const bytes = this.data.readUInt32LE();
        if (bytes > 256000 || bytes % 2 || !this.pending.length) return this.close();
        if (this.data.length < bytes + 4) return;
        const request = this.pending.shift();
        clearTimeout(request.timer);
        request.resolve(this.data.subarray(4, bytes + 4));
        this.data = this.data.subarray(bytes + 4);
      }
    });
  }
  request(op, pcm = Buffer.alloc(0)) {
    if (this.closed) return Promise.reject(Error(unavailable));
    return new Promise((resolve, reject) => {
      const header = Buffer.alloc(5);
      header.write(op);
      header.writeUInt32LE(pcm.length, 1);
      const timer = setTimeout(() => this.close(), op === 'E' ? 15000 : 5000);
      this.pending.push({resolve, reject, timer});
      this.child.stdin.write(Buffer.concat([header, pcm]));
    });
  }
  async score(pcm) {
    const result = await this.request('V', pcm);
    return result.readFloatLE();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
    for (const request of this.pending.splice(0)) {
      clearTimeout(request.timer);
      request.reject(Error(unavailable));
    }
  }
}

function voiced(pcm) {
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return energy > (pcm.length / 2) * 130 ** 2;
}

class LocalSpeaker {
  constructor(driverDir) {
    this.driverDir = driverDir;
    this.generation = 0;
  }
  status() {
    return {enabled: !!this.model, ready: !!this.model && !this.model.closed, enrolling: !!this.pending};
  }
  async enroll(pcm) {
    if (this.pending || this.active) throw Error('请先结束当前录入或审批。');
    if (!Buffer.isBuffer(pcm) || pcm.length % 2 || pcm.length < 96000 || pcm.length > 256000)
      throw Error('请录制 3 至 8 秒的本人语音。');
    let speechMs = 0;
    for (let i = 0; i < pcm.length; i += 640)
      if (voiced(pcm.subarray(i, i + 640))) speechMs += 20;
    if (speechMs < 2500) throw Error('听到的声音太短或太轻，请靠近麦克风再读一次。');
    const next = new NativeSpeaker(this.driverDir);
    this.pending = next;
    this.generation++;
    try {
      await next.request('E', pcm);
      if (this.pending !== next) throw Error('登记已取消。');
      this.model?.close();
      this.model = next;
      this.pending = null;
      return this.status();
    } catch (error) {
      next.close();
      throw error;
    } finally {
      if (this.pending === next) this.pending = null;
    }
  }
  async checkWake(keyword, ring) {
    if (this.pending) return false;
    if (!this.model) return true;
    const generation = this.generation;
    const end = keyword?.receivedSamples;
    if (!Number.isSafeInteger(end)) return false;
    const frames = ring.filter(f => f.generation === keyword.generation && f.end <= end && f.end > end-28800);
    if (frames.at(-1)?.end !== end) return false;
    const pcm = Buffer.concat(frames.map(f => Buffer.from(f.audio, 'base64')));
    const score = await this.model.score(pcm);
    return generation === this.generation && score >= 0.53;
  }
  open(options) {
    if (this.pending) throw Error('正在登记声纹，请稍后再试。');
    if (!this.model) return null;
    if (this.model.closed) throw Error(unavailable);
    if (this.active) throw Error('麦克风正在使用，请先结束当前录入。');
    const gate = new SpeakerStream(this.model, options, () => {
      if (this.active === gate) this.active = null;
    });
    this.active = gate;
    return gate;
  }
  invalidate() {
    this.generation++;
    this.pending?.close();
    this.pending = null;
    this.active?.abort(unavailable);
    this.model?.close();
  }
  clear() {
    this.invalidate();
    this.model = null;
    return this.status();
  }
}

// Probe only complete VoxLock chunks. A weak prefix stays buffered for a
// longer comparison. Never let a previous speaker authorize a new utterance.
const firstProbe = 480 * bytesPerMs;
const probeStep = 240 * bytesPerMs;
const maxWindow = 1440 * bytesPerMs;
const endpoint = 240 * bytesPerMs;

class SpeakerStream {
  constructor(model, {output, error, decision, approval = false}, release) {
    Object.assign(this, {model, output, error, decision, approval, release});
    this.input = Buffer.alloc(0);
    this.samples = Buffer.alloc(0);
    this.silence = 0;
    this.nextProbe = firstProbe;
    this.backlog = 0;
    this.tail = model.request('R').catch(e => this.abort(e.message));
  }
  push(pcm) {
    if (this.closed || this.finishing) return;
    if (!pcm.length || pcm.length % 2) return this.abort('声纹输入音频不完整，请重新开始。');
    this.input = Buffer.concat([this.input, pcm]);
    while (this.input.length >= 3840 && !this.closed) {
      this.enqueue(this.input.subarray(0, 3840));
      this.input = this.input.subarray(3840);
    }
  }
  enqueue(pcm, flush = false) {
    this.backlog += pcm.length;
    if (this.backlog > 160000) return this.abort('声纹处理积压超过五秒，请重新开始。');
    this.tail = this.tail.then(async () => {
      if (this.closed) return;
      if (pcm.length) await this.process(await this.model.request('A', pcm));
      if (flush && !this.closed) {
        await this.process(await this.model.request('F'));
        await this.verify();
      }
      this.backlog -= pcm.length;
    }).catch(e => this.abort(e.message));
  }
  async process(pcm) {
    for (let pos = 0; pos < pcm.length && !this.closed; pos += 640) {
      const part = pcm.subarray(pos, pos + 640);
      this.samples = Buffer.concat([this.samples, part]);
      this.silence = voiced(part) ? 0 : this.silence + part.length;
      if (this.silence === this.samples.length && this.silence >= 3200) {
        this.continuation = null;
        this.output(Buffer.alloc(this.silence));
        this.silence = 0;
        this.samples = Buffer.alloc(0);
      } else if (this.silence >= endpoint || this.samples.length >= maxWindow) {
        await this.verify();
      } else if (!this.approval && !this.silence && this.samples.length >= this.nextProbe) {
        this.nextProbe += probeStep;
        await this.verify(true);
      }
    }
  }
  async verify(early = false) {
    const pcm = this.samples;
    if (!pcm.length || this.closed) return;
    const speech = pcm.subarray(0, pcm.length - this.silence);
    // Endpoint context helps short phrases. Approval remains independent and
    // never uses provisional scores or preceding dictation as identity evidence.
    const enough = speech.length >= 160*bytesPerMs;
    let score = enough ? await this.model.score(this.approval ? pcm : speech) : -1;
    if (this.closed) return;
    // The earliest cut needs stronger evidence: a marginal pass here
    // otherwise splits short phrases before their final syllable.
    const threshold = early && pcm.length === firstProbe ? 0.60 : 0.53;
    let accepted = score >= (this.approval ? 0.55 : threshold);
    if (!accepted && !this.approval && enough && this.silence && speech.length < firstProbe * 2) {
      const withTail = await this.model.score(pcm);
      score = Math.max(score, withTail);
      accepted = withTail >= 0.55;
      if (this.closed) return;
    }
    // Score the final syllable with a small overlap instead of comparing it
    // in isolation. Never carry this evidence over a pause or into approval.
    if (!accepted && this.continuation && speech.length && (score >= 0.32 || !enough)) {
      const suffix = speech.length < firstProbe ? pcm : speech;
      accepted = await this.model.score(Buffer.concat([this.continuation, suffix])) >= 0.55;
      if (this.closed) return;
    }
    if (early && !accepted) return;
    this.nextProbe = firstProbe;
    this.continuation = accepted && !this.approval && !this.silence
      ? Buffer.concat([this.continuation || Buffer.alloc(0), speech]).subarray(-maxWindow)
      : null;
    this.decision?.({accepted, early, durationMs: pcm.length/bytesPerMs, queuedMs: this.backlog/bytesPerMs});
    const data = accepted ? pcm : Buffer.alloc(pcm.length);
    for (let i = 0; i < data.length && !this.closed; i += 3840) this.output(data.subarray(i, i+3840));
    this.samples = Buffer.alloc(0);
    this.silence = 0;
  }
  async finish() {
    if (this.finishing || this.closed) return this.tail;
    this.finishing = true;
    this.enqueue(this.input, true);
    await this.tail;
  }
  abort(reason) {
    if (this.closed) return;
    this.close();
    this.error(reason);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.release();
  }
}

module.exports = {LocalSpeaker};
