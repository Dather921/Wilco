#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fcntl.h>
#include <io.h>
#include <iostream>
#include <vector>
#include "c-api.h"

// Local pipes only. Each packet is an opcode, a uint32 byte count and mono PCM16.
// Replies use a byte count followed by PCM16, a float similarity, or an empty ACK.
constexpr int rate = 16000;
using Samples = std::vector<float>;
using Extractor = SherpaOnnxSpeakerEmbeddingExtractor;

static void reply(const void *data = nullptr, uint32_t size = 0) {
    std::cout.write(reinterpret_cast<const char *>(&size), sizeof(size));
    if (size) std::cout.write(static_cast<const char *>(data), size);
    std::cout.flush();
}

static Samples embedding(const Extractor *model, const Samples &pcm) {
    const auto *stream = SherpaOnnxSpeakerEmbeddingExtractorCreateStream(model);
    if (!stream) return {};
    SherpaOnnxOnlineStreamAcceptWaveform(stream, rate, pcm.data(), static_cast<int>(pcm.size()));
    SherpaOnnxOnlineStreamInputFinished(stream);
    Samples result;
    if (SherpaOnnxSpeakerEmbeddingExtractorIsReady(model, stream)) {
        const auto *data = SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding(model, stream);
        if (data) {
            result.assign(data, data + SherpaOnnxSpeakerEmbeddingExtractorDim(model));
            SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding(data);
        }
    }
    SherpaOnnxDestroyOnlineStream(stream);
    return result;
}

static float similarity(const Samples &a, const Samples &b) {
    if (a.empty() || a.size() != b.size()) return -1;
    double dot = 0, aa = 0, bb = 0;
    for (size_t i = 0; i < a.size(); ++i) {
        dot += a[i]*b[i];
        aa += a[i]*a[i];
        bb += b[i]*b[i];
    }
    return aa*bb > 0 ? static_cast<float>(dot/std::sqrt(aa*bb)) : -1;
}

static int serve(const Extractor *model, const SherpaOnnxOnlineSpeechDenoiser *filter) {
    Samples reference;
    char op;
    while (std::cin.get(op)) {
        uint32_t bytes;
        if (!std::cin.read(reinterpret_cast<char *>(&bytes), 4) ||
            bytes > 16*rate || bytes%2) return 2;
        std::vector<int16_t> input(bytes/2);
        if (bytes && !std::cin.read(reinterpret_cast<char *>(input.data()), bytes)) return 2;
        Samples pcm(input.size());
        for (size_t i = 0; i < pcm.size(); ++i) pcm[i] = input[i]/32768.f;
        if (op == 'E') {
            if (!reference.empty() || pcm.size() < 3*rate ||
                SherpaOnnxOnlineSpeechDenoiserSetVoiceSample(filter, pcm.data(),
                    static_cast<int>(pcm.size()), rate) != 0) return 3;
            reference = embedding(model, pcm);
            if (reference.empty()) return 3;
            reply();
            continue;
        }
        if (reference.empty()) return 4;
        if (op == 'V') {
            float score = pcm.size() < 1600 ? -1 : similarity(reference, embedding(model, pcm));
            reply(&score, sizeof(score));
        } else if (op == 'R') {
            SherpaOnnxOnlineSpeechDenoiserReset(filter);
            reply();
        } else if (op == 'A' || op == 'F') {
            const auto *out = op == 'F' ? SherpaOnnxOnlineSpeechDenoiserFlush(filter)
                : SherpaOnnxOnlineSpeechDenoiserRun(filter, pcm.data(),
                    static_cast<int>(pcm.size()), rate);
            if (!out) {
                reply();
                continue;
            }
            if (out->sample_rate != rate || out->n < 0 || out->n > 8*rate) return 5;
            std::vector<int16_t> clean(out->n);
            for (int i = 0; i < out->n; ++i)
                clean[i] = static_cast<int16_t>(std::clamp(out->samples[i], -1.f, 1.f)*32767);
            SherpaOnnxDestroyDenoisedAudio(out);
            reply(clean.data(), static_cast<uint32_t>(clean.size()*2));
        } else return 6;
    }
    return 0;
}

int main() {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    SherpaOnnxOnlineSpeechDenoiserConfig config{};
    config.model.provider = "cpu";
    config.model.num_threads = 1;
    config.model.voxlock.enroll_model = "voxlock_enroll.onnx";
    config.model.voxlock.chunk_model = "voxlock_chunk_int8.onnx";
    SherpaOnnxSpeakerEmbeddingExtractorConfig speaker{};
    speaker.model = "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx";
    speaker.provider = "cpu";
    speaker.num_threads = 1;
    const auto *filter = SherpaOnnxCreateOnlineSpeechDenoiser(&config);
    const auto *model = SherpaOnnxCreateSpeakerEmbeddingExtractor(&speaker);
    int result = filter && model ? serve(model, filter) : 1;
    if (model) SherpaOnnxDestroySpeakerEmbeddingExtractor(model);
    if (filter) SherpaOnnxDestroyOnlineSpeechDenoiser(filter);
    return result;
}
