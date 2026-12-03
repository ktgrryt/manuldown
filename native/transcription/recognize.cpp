// The macOS release ships a framework. Adapt its C API to a private stdin/stdout pipe.
#include <whisper/whisper.h>
#include <algorithm>
#include <cstdio>
#include <cstdint>
#include <vector>
#include <string>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    auto options = whisper_context_default_params();
    // Metal does the heavy work, so the CPU stays nearly idle while recording (about a tenth of the CPU time on base).
    options.use_gpu = true;
    auto *context = whisper_init_from_file_with_params(argv[1], options);
    if (!context) {
        // No usable GPU: try again on the CPU before giving up.
        options.use_gpu = false;
        context = whisper_init_from_file_with_params(argv[1], options);
    }
    if (!context) return 2;
    uint32_t count;
    while (fread(&count, sizeof(count), 1, stdin) == 1) {
        if (!count || count > 16 * WHISPER_SAMPLE_RATE) return 3;
        std::vector<int16_t> pcm(count);
        if (fread(pcm.data(), sizeof(int16_t), count, stdin) != count) return 3;
        std::vector<float> samples(std::max(count, (uint32_t) WHISPER_SAMPLE_RATE), 0);
        for (size_t i = 0; i < count; ++i) samples[i] = pcm[i] / 32768.0f;
        auto params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        params.language = "auto";
        params.n_threads = 4;
        params.no_context = true;
        params.no_timestamps = true;
        params.suppress_nst = true;
        params.print_progress = params.print_realtime = params.print_timestamps = false;
        params.greedy.best_of = 1;
        if (whisper_full(context, params, samples.data(), (int)samples.size())) return 4;
        std::string text;
        for (int i = 0; i < whisper_full_n_segments(context); ++i) {
            if (const char *segment = whisper_full_get_segment_text(context, i)) {
                text += segment;
            }
        }
        uint32_t length = (uint32_t)text.size();
        if (fwrite(&length, sizeof(length), 1, stdout) != 1 ||
            (length > 0 && fwrite(text.data(), 1, length, stdout) != length) ||
            fflush(stdout) != 0) {
            whisper_free(context);
            return 5;
        }
    }
    whisper_free(context);
    return 0;
}
