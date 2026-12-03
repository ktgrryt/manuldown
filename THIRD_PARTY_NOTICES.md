# Third-party notices

## Carbon Icons

ManulDown includes selected UI icons from IBM's
[`@carbon/icons` 11.92.0](https://github.com/carbon-design-system/carbon/tree/main/packages/icons).

Copyright IBM Corp. 2016, 2023. Copyright 2015 IBM Corp.

These icons are licensed under the Apache License, Version 2.0. A full copy
of the license is included at [media/vendor/carbon-icons/LICENSE](./media/vendor/carbon-icons/LICENSE).
Source SVGs are unchanged; ManulDown generates CSS masks and adds theme color
inheritance and CSS class names. See the [vendored asset documentation](./media/vendor/carbon-icons/README.md).

## Optional local transcription

ManulDown’s source remains MIT licensed. The following components are acquired separately when the transcription feature is used.

- The CPU binaries and Apple framework come from the MIT-licensed whisper.cpp project. [Pinned whisper.cpp release](https://github.com/ggml-org/whisper.cpp/releases/tag/b5454) · [Upstream license](https://github.com/ggml-org/whisper.cpp/blob/b5454/LICENSE)
- The multilingual tiny, base, small and medium GGML models are conversions of OpenAI Whisper weights, licensed under MIT. [Model distribution](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) · [OpenAI Whisper license](https://github.com/openai/whisper/blob/main/LICENSE)
- On Windows, NAudio 1.10.0 is © Mark Heath and contributors, distributed under the Microsoft Public License. Its WDL resampler is based on work by Cockos Incorporated. [NAudio 1.10.0 license](https://github.com/naudio/NAudio/blob/v1.10.0/license.txt) · [WDL attribution and terms](https://github.com/naudio/NAudio/blob/v1.10.0/NAudio/Dsp/WdlResampler.cs)

Linux capture uses the user’s installed FFmpeg and PulseAudio tools. Full license texts for the downloaded whisper.cpp, Whisper weights and Windows audio library accompany the extension. [Transcription licenses](./native/transcription/LICENSES.txt)
